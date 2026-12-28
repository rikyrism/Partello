// "Most played": the songs all rooms keep choosing, one tap from the queue.
// Adding from here asks YouTube for nothing that counts towards the daily limit.

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Check, Plus } from 'lucide-react'
import { IconButton } from '../../components/Button'
import { ListeningFriend } from '../../components/Doodles'
import { useToast } from '../../components/Toast'
import { useT } from '../../i18n'
import type { Song } from '../../realtime/protocol'
import { useController, useRoom, useSelf } from '../../room/context'
import { nameOf, ranked, watchUrl } from './songs'

const MOVE_MS = 280
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function MostPlayed({ songs }: { songs: Song[] | null }) {
  const t = useT()
  const list = useMemo(() => ranked(songs ?? []), [songs])
  const root = useRef<HTMLOListElement>(null)

  // A song that climbs glides to its new place.
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, number>()
    for (const el of root.current?.children ?? []) {
      if (!(el instanceof HTMLElement)) continue
      const id = el.dataset.song!
      const before = tops.current.get(id)
      next.set(id, el.offsetTop)
      if (before !== undefined && before !== el.offsetTop && !still) {
        el.animate?.([{ transform: `translateY(${before - el.offsetTop}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE })
      }
    }
    tops.current = next
  }, [list])

  if (!songs) return <div className="mt-3 h-20 animate-pulse rounded-2xl bg-raised" aria-label={t('Loading songs')} />
  if (!list.length) {
    return (
      <div>
        <ListeningFriend className="mx-auto mt-8 w-32" />
        <p className="mx-auto max-w-[32ch] pt-3 text-center text-room-muted">
          {t('Songs people play in music mode show up here for 60 days. Add them again with one tap.')}
        </p>
      </div>
    )
  }
  return (
    <ol ref={root} aria-label={t('Most played')} className="flex flex-col gap-1 pt-3">
      {list.map((song, i) => (
        <SongRow key={song.video_id} song={song} rank={i + 1} />
      ))}
    </ol>
  )
}

function SongRow({ song, rank }: { song: Song; rank: number }) {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const self = useSelf()
  const hostOnly = useRoom((s) => s.room?.settings.queue_mode === 'host_only')
  const connected = useRoom((s) => s.status === 'open')
  const queued = useRoom((s) => s.queue.some((q) => q.video_id === song.video_id))
  const playing = useRoom((s) => s.playback?.status !== 'ended' && s.playback?.item?.video_id === song.video_id)
  const [busy, setBusy] = useState(false)
  const { title, artist } = nameOf(song)

  const add = async () => {
    setBusy(true)
    try {
      await ctrl.queueAdd(watchUrl(song.video_id))
      toast(t('Added to the queue: {title}', { title }))
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <li data-song={song.video_id} className="flex items-center gap-3 rounded-2xl bg-panel py-1.5 pr-1 transition-colors hover:bg-raised">
      <span className="tabular w-7 shrink-0 text-right font-bold text-room-muted">{rank}</span>
      <span className="size-12 shrink-0 overflow-hidden rounded-lg bg-room-line">
        {/* YouTube's 4:3 pictures have black bars above and below. */}
        <img src={song.thumbnail_url} alt="" loading="lazy" className="size-full scale-[1.36] object-cover" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.9375rem] leading-snug font-semibold text-room-ink" title={song.title}>
          {title}
        </p>
        {artist && <p className="truncate text-small text-room-muted">{artist}</p>}
        <p className="tabular text-small text-room-muted">
          {song.plays === 1 ? t('Played once') : t('Played {n} times', { n: song.plays })}
        </p>
      </div>
      {playing || queued ? (
        <span
          role="img"
          aria-label={playing ? t('Now playing') : t('In the queue')}
          title={playing ? t('Now playing') : t('In the queue')}
          className="grid size-11 shrink-0 place-items-center text-brand"
        >
          {playing ? <AudioLines className="size-5" /> : <Check className="pop-in size-5" />}
        </span>
      ) : (
        (!hostOnly || self?.is_host) && (
          <IconButton label={t('Add "{title}" to the queue', { title })} disabled={!connected || busy} onClick={() => void add()}>
            <Plus className="size-5" />
          </IconButton>
        )
      )}
    </li>
  )
}
