// The songs played in music mode, over all rooms: their ranking, and finding
// them while typing, without asking YouTube.

import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api'
import type { Song } from '../../realtime/protocol'
import { useController, useRoom } from '../../room/context'
import { songOf } from '../music/song'

/** Most played first; between equals the one heard last. */
export function ranked(songs: Song[]): Song[] {
  return [...songs].sort((a, b) => b.plays - a.plays || b.last_at - a.last_at)
}

const plain = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Every word typed so far starts a word of the title or the artist. */
export function matching(songs: Song[], query: string, max: number): Song[] {
  const words = plain(query).split(' ').filter(Boolean)
  if (!words.length) return []
  return ranked(songs)
    .filter((s) => {
      const text = ` ${plain(`${s.title} ${s.author ?? ''}`)}`
      // Chinese has no spaces between words.
      return words.every((w) => text.includes(/^[\p{L}\p{N}]*\p{Script=Han}/u.test(w) ? w : ` ${w}`))
    })
    .slice(0, max)
}

export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`

/** "December" and "Neck Deep" out of the video's title and channel. */
export const nameOf = (s: Song) => songOf({ title: s.title, author: s.author })

/** The song that just went off is counted first. */
const COUNTED_MS = 1500

/** The shared list, read again whenever another song starts; null until it is here. */
export function useSongs(on: boolean): Song[] | null {
  const ctrl = useController()
  const playing = useRoom((s) => s.playback?.item?.id)
  const [songs, setSongs] = useState<Song[] | null>(null)
  const here = useRef(false)
  useEffect(() => {
    if (!on) return
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        here.current = true
        api
          .songs(ctrl.slug, ctrl.token, controller.signal)
          .then((r) => setSongs(r.songs))
          .catch(() => {
            // People can still search and paste links; the next song tries again.
            if (!controller.signal.aborted) setSongs((s) => s ?? [])
          })
      },
      here.current ? COUNTED_MS : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [on, playing, ctrl])
  return songs
}
