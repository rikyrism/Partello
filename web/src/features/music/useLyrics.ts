// Timed lyrics from LRCLIB, a free and open lyrics library. Only the song's
// name and artist are sent.

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { QueueItem } from '../../realtime/protocol'
import { bestMatch, parseLrc, parseTimedWords, songOf, type LyricLine, type LyricsMatch, type Song } from './song'

const API = 'https://lrclib.net/api/search?'

async function search(params: Record<string, string>, signal: AbortSignal): Promise<LyricsMatch[]> {
  const res = await fetch(API + new URLSearchParams(params).toString(), { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!res.ok) throw new Error(`lyrics: ${res.status}`)
  const list: unknown = await res.json()
  const whole = (m: Partial<LyricsMatch> | null) => typeof m?.id === 'number' && typeof m?.trackName === 'string' && typeof m.artistName === 'string' && typeof m.duration === 'number'
  return Array.isArray(list) ? (list as LyricsMatch[]).filter(whole) : []
}

async function find(song: Song, signal: AbortSignal): Promise<LyricsMatch[]> {
  const exact = await search({ track_name: song.title, ...(song.artist ? { artist_name: song.artist } : {}) }, signal)
  if (bestMatch(exact, song, null)) return exact
  return [...exact, ...(await search({ q: `${song.title} ${song.artist}`.trim() }, signal))]
}

export type LyricsState = { status: 'loading' | 'none' } | { status: 'found'; id: number; lines: LyricLine[]; length: number }

export function useLyrics(item: QueueItem | null, duration: number | null): LyricsState {
  const wanted = item && !item.media_url ? item : null
  const song = wanted ? songOf(wanted) : null
  const query = useQuery({
    queryKey: ['lyrics', wanted?.video_id],
    queryFn: ({ signal }) => find(song!, signal),
    enabled: !!song?.title,
    staleTime: Infinity,
    retry: 2,
  })
  const title = song?.title
  const artist = song?.artist
  const found = useMemo(() => {
    if (!query.data || title == null) return null
    const match = bestMatch(query.data, { title, artist: artist ?? '' }, duration)
    const timed = match?.hasWordSync && match.lyricsfile ? parseTimedWords(match.lyricsfile) : []
    const parsed = timed.length ? timed : match?.syncedLyrics ? parseLrc(match.syncedLyrics) : []
    return parsed.some((l) => l.text) ? { id: match!.id, lines: parsed, length: match!.duration } : null
  }, [query.data, title, artist, duration])
  if (found) return { status: 'found', ...found }
  return { status: query.isLoading ? 'loading' : 'none' }
}
