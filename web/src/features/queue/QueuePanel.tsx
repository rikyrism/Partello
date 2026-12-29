import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { EmptyBucket, ListeningFriend } from '../../components/Doodles'
import { Captions, Film, ListPlus, Play, Plus, Search, Trash2, Upload, X } from 'lucide-react'
import { Button, IconButton } from '../../components/Button'
import { useToast } from '../../components/Toast'
import { useCanControl, useController, useRoom, useSelf } from '../../room/context'
import type { QueueItem, Song } from '../../realtime/protocol'
import { parseYouTubeId, playlistIdOf } from '../../lib/youtube'
import { isMkv, mkvToMp4 } from '../../lib/mkv'
import { cx, formatTime } from '../../lib/format'
import { api, ApiError, type SearchResult } from '../../lib/api'
import {
  MERGE_AUDIO_ACCEPT,
  MERGE_SUBTITLE_ACCEPT,
  MERGE_VIDEO_ACCEPT,
  EARLY_SECONDS,
  MKV_ACCEPT,
  attachSubtitles,
  canStartEarly,
  earlyStartShare,
  mergeUploads,
  playsAsIs,
  uploadVideo,
  type EarlyProgress,
  type MediaInfo,
} from '../../lib/upload'
import { AddedBy } from '../../components/AddedBy'
import { translate, useT } from '../../i18n'
import { MostPlayed } from './MostPlayed'
import { matching, nameOf, useSongs, watchUrl } from './songs'
import { SortableQueue } from './SortableQueue'
import { useWakeLock } from '../player/useWakeLock'

/** The least height of the list (pixels) with the current video pinned to its top. */
const PIN_FROM = 300

export function QueuePanel() {
  const t = useT()
  const queue = useRoom((s) => s.queue)
  const playback = useRoom((s) => s.playback)
  const synced = useRoom((s) => s.synced)
  const music = useRoom((s) => s.room?.settings.mode === 'music')
  const songs = useSongs(music)
  const [view, setView] = useState<'queue' | 'songs'>('queue')
  const now = playback?.item && playback.status !== 'idle' ? playback.item : null
  const showSongs = music && view === 'songs'
  // What plays stays in view while the queue scrolls, unless that leaves no room for the queue.
  const scroller = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  useEffect(() => {
    const el = scroller.current
    if (!el || !('ResizeObserver' in window)) return
    const watch = new ResizeObserver(() => setTall(el.clientHeight >= PIN_FROM))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AddVideoForm songs={songs} />
      {/* `isolate`: what is pinned in here stays below the search results. */}
      <div ref={scroller} data-queue-scroll className="scrollbar-thin isolate min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {!synced ? (
          <div className="mt-3 h-20 animate-pulse rounded-2xl bg-raised" aria-label={t('Loading queue')} />
        ) : (
          <>
            {music && (
              <div role="group" aria-label={t('Songs to show')} className="flex gap-1 pt-1">
                {(
                  [
                    ['queue', t('Up next'), queue.length],
                    ['songs', t('Most played'), 0],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={view === id}
                    onClick={() => setView(id)}
                    className={cx(
                      'min-h-11 rounded-full px-3.5 text-small font-semibold transition-colors duration-150',
                      view === id ? 'bg-brand-soft text-brand' : 'text-room-muted hover:bg-raised hover:text-room-ink',
                    )}
                  >
                    {label}
                    {count > 0 && <span className="tabular pl-1.5 font-medium">{count}</span>}
                  </button>
                ))}
              </div>
            )}
            {showSongs && <MostPlayed songs={songs} />}
            {!showSongs && now && (
              <section aria-label={t('Now playing')} className={cx('-mx-3 bg-panel px-3 pt-3', tall && 'sticky top-0 z-20 pb-2')}>
                <h3 className="pb-2 text-small font-semibold text-room-muted">
                  {playback?.status === 'ended' ? t('Last played') : t('Now playing')}
                </h3>
                <VideoRow item={now} current />
              </section>
            )}
            {!showSongs && (
              <section aria-label={t('Up next')} className="pt-4">
                {/* With nothing on, the switch right above already says it. */}
                <h3 className={music && !now ? 'sr-only' : 'pb-2 text-small font-semibold text-room-muted'}>
                  {t('Up next')}
                  {queue.length > 0 ? ` · ${queue.length}` : ''}
                </h3>
                {queue.length === 0 ? (
                  <div>
                    {music ? <ListeningFriend className="mx-auto mt-4 w-32" /> : <EmptyBucket className="mx-auto mt-4 w-32" />}
                    <p className="pt-3 text-center text-room-muted">
                      {music
                        ? t('The queue is empty. Add a song above and it plays next.')
                        : t('The queue is empty. Add a link above and it plays after the current video.')}
                    </p>
                  </div>
                ) : (
                  <SortableQueue queue={queue} row={(item, handle) => <VideoRow item={item} handle={handle} />} />
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function AddVideoForm({ songs }: { songs: Song[] | null }) {
  const t = useT()
  const ctrl = useController()
  const self = useSelf()
  const queueMode = useRoom((s) => s.room?.settings.queue_mode)
  const connected = useRoom((s) => s.status === 'open')
  const searchEnabled = useRoom((s) => !!s.limits?.search_enabled)
  const playlistImport = useRoom((s) => !!s.limits?.playlist_import)
  const toast = useToast()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(0)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const music = useRoom((s) => s.room?.settings.mode === 'music')
  const allowed = queueMode !== 'host_only' || !!self?.is_host

  const isLink = looksLikeLink(value)
  const playlistId = isLink ? playlistIdOf(value) : null
  const query = !isLink ? value.trim() : ''
  const { search, ask } = useYouTubeSearch(ctrl.slug, ctrl.token, query)
  const results = search.results
  // Songs played before show while typing; YouTube is asked only on request.
  const known = useMemo(() => (music && songs && query.length >= 2 ? matching(songs, query, KNOWN_MAX) : []), [music, songs, query])
  const canAsk = searchEnabled && query.length >= 2 && (search.status === 'idle' || search.status === 'error')
  const showList = open && query.length >= 2 && (searchEnabled || known.length > 0)
  // `active` follows the arrow keys only: a mouse resting on the list must not
  // change what Enter does.
  const options: Option[] = [
    ...known.map((song) => ({
      kind: 'known' as const,
      id: `song-opt-${song.video_id}`,
      song,
    })),
    ...(canAsk ? [{ kind: 'ask' as const, id: 'search-opt-ask' }] : []),
    ...results.map((result) => ({
      kind: 'result' as const,
      id: `search-opt-${result.video_id}`,
      result,
    })),
  ]

  const askYouTube = () => {
    setError(null)
    setOpen(true)
    setActive(-1)
    ask(query)
  }

  const add = async (url: string, title?: string) => {
    setPending((n) => n + 1)
    setError(null)
    // Free at once for the next song, also while this one is on its way.
    setValue('')
    setOpen(false)
    setActive(-1)
    try {
      await ctrl.queueAdd(url)
      if (title !== undefined) toast(t('Added to the queue: {title}', { title }))
    } catch (err) {
      setError((err as Error).message)
      // A link that failed comes back to be corrected.
      if (title === undefined) setValue((v) => v || url)
    } finally {
      setPending((n) => n - 1)
    }
  }

  const addPlaylist = async () => {
    setBusy(true)
    setError(null)
    try {
      await ctrl.queueAdd(value.trim(), true)
      setValue('')
      toast(t('Playlist added to the queue'))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const choose = (o: Option) => {
    if (o.kind === 'ask') askYouTube()
    else if (o.kind === 'known') void add(watchUrl(o.song.video_id), nameOf(o.song).title)
    else void add(watchUrl(o.result.video_id), o.result.title)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!value.trim()) return
    if (showList && options[active]) {
      choose(options[active])
      return
    }
    if (searchEnabled && query.length >= 2 && !parseYouTubeId(value)) {
      if (canAsk) askYouTube()
      // Already answered: go to the first result.
      else if (results.length) {
        setOpen(true)
        setActive(known.length)
      }
      return
    }
    if (!parseYouTubeId(value)) {
      // A playlist page link has no single video in it.
      if (playlistId) {
        if (playlistImport) void addPlaylist()
        else setError(t("Playlist import isn't set up on this server. Add the videos one by one."))
        return
      }
      setError(searchEnabled && !isLink ? t('Type at least 2 characters to search') : t("That doesn't look like a YouTube video link."))
      return
    }
    void add(value.trim())
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!showList || options.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => (i + 1) % options.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (i <= 0 ? options.length - 1 : i - 1))
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  if (!allowed) {
    return <p className="bg-panel px-3 py-3 text-small text-room-muted">{t('Only the host can add videos in this room.')}</p>
  }

  const activeId = showList ? options[active]?.id : undefined
  const searching = searchEnabled && !!query && !parseYouTubeId(value)

  return (
    <div className="relative z-20 bg-panel p-2">
      <form onSubmit={submit} noValidate className="flex gap-2">
        <label htmlFor="queue-url" className="sr-only">
          {searchEnabled ? t('Search YouTube or paste a link') : t('YouTube link')}
        </label>
        <div className="relative min-w-0 flex-1">
          {searchEnabled && !isLink && (
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-room-muted" aria-hidden="true" />
          )}
          <input
            id="queue-url"
            type="text"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint={searching ? 'search' : 'done'}
            role={searchEnabled ? 'combobox' : undefined}
            aria-expanded={searchEnabled ? showList : undefined}
            aria-controls={searchEnabled ? 'search-results' : undefined}
            aria-activedescendant={activeId}
            aria-autocomplete={searchEnabled ? 'list' : undefined}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError(null)
              setOpen(true)
              setActive(-1)
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            placeholder={
              searchEnabled ? (music ? t('Song title or lyrics') : t('Search YouTube or paste a link')) : t('Paste a YouTube link')
            }
            aria-invalid={!!error}
            aria-describedby={error ? 'queue-error' : undefined}
            className={cx(
              'h-11 w-full rounded-full border border-room-line bg-panel pr-4 text-[0.9375rem] text-room-ink placeholder:text-room-muted focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none',
              searchEnabled && !isLink ? 'pl-10' : 'pl-4',
            )}
          />
        </div>
        <Button
          type="submit"
          tone="dark"
          loading={busy || (pending > 0 && !value)}
          disabled={!connected || !value.trim()}
          icon={searching ? <Search className="size-4" /> : <Plus className="size-4" />}
        >
          {searching ? t('Search') : t('Add')}
        </Button>
        <UploadButton />
      </form>
      {playlistId && playlistImport && parseYouTubeId(value) && (
        <div className="flex flex-wrap items-center gap-2 px-1 pt-2 text-small text-room-muted">
          <span className="flex-1">{t('This link is part of a playlist.')}</span>
          <Button
            size="sm"
            tone="dark"
            variant="secondary"
            disabled={!connected || busy}
            onClick={() => void addPlaylist()}
            icon={<ListPlus className="size-4" />}
          >
            {t('Add the whole playlist')}
          </Button>
        </div>
      )}
      {error && (
        <p id="queue-error" role="alert" className="px-1 pt-2 text-small text-danger">
          {error}
        </p>
      )}
      {showList && (
        <div className="pop-in absolute inset-x-2 top-full z-30 max-h-[min(60vh,28rem)] overflow-y-auto rounded-2xl border border-room-line bg-panel shadow-pop scrollbar-thin">
          {options.length > 0 && (
            <ul id="search-results" role="listbox" aria-label={t('Search results')} className="p-1">
              {known.length > 0 && (
                <li role="presentation" className="px-2 pt-2 pb-1 text-small font-semibold text-room-muted">
                  {t('Most played')}
                </li>
              )}
              {known.map((song) => {
                const { title, artist } = nameOf(song)
                const plays = song.plays === 1 ? t('Played once') : t('Played {n} times', { n: song.plays })
                return (
                  <ResultRow
                    key={song.video_id}
                    id={`song-opt-${song.video_id}`}
                    active={activeId === `song-opt-${song.video_id}`}
                    onChoose={() => void add(watchUrl(song.video_id), title)}
                    picture={song.thumbnail_url}
                    title={title}
                    detail={artist ? `${artist} · ${plays}` : plays}
                  />
                )
              })}
              {canAsk && (
                <li
                  id="search-opt-ask"
                  role="option"
                  aria-selected={activeId === 'search-opt-ask'}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={askYouTube}
                  className={cx(
                    'flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 font-semibold text-brand',
                    activeId === 'search-opt-ask' ? 'bg-brand-soft' : 'hover:bg-raised',
                  )}
                >
                  <Search className="size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{t('Search YouTube for "{query}"', { query })}</span>
                </li>
              )}
              {results.length > 0 && known.length > 0 && (
                <li role="presentation" className="px-2 pt-3 pb-1 text-small font-semibold text-room-muted">
                  {t('From YouTube')}
                </li>
              )}
              {results.map((r) => (
                <ResultRow
                  key={r.video_id}
                  id={`search-opt-${r.video_id}`}
                  active={activeId === `search-opt-${r.video_id}`}
                  onChoose={() => void add(watchUrl(r.video_id), r.title)}
                  picture={r.thumbnail_url}
                  badge={r.is_live ? t('Live') : r.duration ? formatTime(r.duration) : ''}
                  title={r.title}
                  detail={r.channel}
                />
              ))}
            </ul>
          )}
          {search.status === 'loading' && <SearchSkeleton />}
          {search.status === 'error' && <p className="p-3 text-small text-danger">{search.error}</p>}
          {search.status === 'done' && results.length === 0 && (
            <p className="p-3 text-small text-room-muted">{t('No playable videos found for "{query}".', { query })}</p>
          )}
          {results.length > 0 && (
            <p className="px-3 py-2 text-xs text-room-muted">{t('Results from YouTube. Only videos that can play here are shown.')}</p>
          )}
        </div>
      )}
    </div>
  )
}

type Option = { kind: 'known'; id: string; song: Song } | { kind: 'ask'; id: string } | { kind: 'result'; id: string; result: SearchResult }

function ResultRow(p: {
  id: string
  active: boolean
  onChoose: () => void
  picture: string
  badge?: string
  title: string
  detail: string
}) {
  return (
    <li
      id={p.id}
      role="option"
      aria-selected={p.active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={p.onChoose}
      className={cx('flex cursor-pointer gap-3 rounded-xl p-2', p.active ? 'bg-brand-soft' : 'hover:bg-raised')}
    >
      <span className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-raised">
        <img src={p.picture} alt="" loading="lazy" className="size-full object-cover" />
        {p.badge && (
          <span className="tabular absolute right-1 bottom-1 rounded bg-black/75 px-1 text-xs font-semibold text-white">{p.badge}</span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="line-clamp-2 text-[0.9375rem] leading-snug font-medium text-room-ink">{p.title}</span>
        <span className="truncate pt-0.5 text-small text-room-muted">{p.detail}</span>
      </span>
      <span className="grid w-8 shrink-0 place-items-center text-room-muted" aria-hidden="true">
        <Plus className="size-4" />
      </span>
    </li>
  )
}

type Stage =
  | { kind: 'prepare'; progress: number }
  | { kind: 'upload'; label: string; sent: number; total: number }
  | { kind: 'choose'; info: MediaInfo }
  | { kind: 'merge'; converting: boolean; progress?: number }

type Choice = 'as_is' | 'compatible' | 'light'

/** Above this, friends on ordinary home internet start to buffer. */
const HEAVY_KBPS = 8000
const SUBTITLES_MAX = 6

/**
 * Sends a video file to the server, then queues it for everyone. When the
 * server can merge (ffmpeg), the sound and subtitles may come as separate
 * files: they are combined first. Sound browsers can't play is fixed on the
 * way, and a picture some browsers can't show (H.265, 10-bit) or a very heavy
 * file gets a choice: convert it, make it lighter, or play it as it is.
 */
function UploadButton() {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const enabled = useRoom((s) => !!s.limits?.uploads)
  const canMerge = useRoom((s) => !!s.limits?.merge)
  const canSubtitle = useRoom((s) => !!(s.limits?.merge || s.limits?.subtitles))
  const hours = useRoom((s) => s.limits?.upload_hours ?? 48)
  const roomHours = useRoom((s) => (s.room?.settings.permanent ? undefined : s.limits?.room_hours))
  const connected = useRoom((s) => s.status === 'open')
  const quickInput = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)
  const decide = useRef<((c: Choice | null) => void) | null>(null)
  const [open, setOpen] = useState(false)
  const [video, setVideo] = useState<File | null>(null)
  const [audio, setAudio] = useState<File | null>(null)
  const [subtitles, setSubtitles] = useState<File[]>([])
  const [audioOffset, setAudioOffset] = useState('0')
  const [subtitleOffset, setSubtitleOffset] = useState('0')
  const [stage, setStage] = useState<Stage | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Watching before the upload is complete: waiting for enough, or on already. */
  const [early, setEarly] = useState<{
    on: boolean
    atPct: number
    canStart: boolean
  } | null>(null)
  const startEarly = useRef<(() => void) | null>(null)
  const working = !!stage
  // A phone that locks its screen stops sending.
  useWakeLock(working)

  // Closing the tab ends the upload: ask first, then let the room move on.
  useEffect(() => {
    if (!working) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    const gone = () => abort.current?.abort()
    window.addEventListener('beforeunload', ask)
    window.addEventListener('pagehide', gone)
    return () => {
      window.removeEventListener('beforeunload', ask)
      window.removeEventListener('pagehide', gone)
    }
  }, [working])

  useEffect(
    () => () => {
      abort.current?.abort()
      decide.current?.(null)
    },
    [],
  )

  if (!enabled) return null

  const reset = () => {
    setVideo(null)
    setAudio(null)
    setSubtitles([])
    setAudioOffset('0')
    setSubtitleOffset('0')
  }

  const ask = (info: MediaInfo) =>
    new Promise<Choice | null>((resolve) => {
      decide.current = (c) => {
        decide.current = null
        resolve(c)
      }
      setStage({ kind: 'choose', info })
    })

  const run = async (picked: { video: File; audio?: File | null; subtitles?: File[] }) => {
    const controller = new AbortController()
    abort.current = controller
    ctrl.setUpload(() => controller.abort())
    setError(null)
    let files = picked
    let release: (() => void) | undefined
    if (!canMerge && isMkv(picked.video)) {
      setStage({ kind: 'prepare', progress: 0 })
      try {
        const made = await mkvToMp4(picked.video, (progress) => setStage({ kind: 'prepare', progress }), controller.signal)
        release = made.release
        files = { ...picked, video: made.file }
      } catch (err) {
        if (!controller.signal.aborted) {
          const message = (err as Error).message || t('Upload failed')
          setError(message)
          toast(t('Upload stopped: {reason}', { reason: message }), 'error')
        }
        setStage(null)
        abort.current = null
        ctrl.setUpload(null)
        return
      }
    }
    const subs = files.subtitles ?? []
    const subtitleParts = subs.map((file) => ({
      file,
      kind: 'subtitle' as const,
      label: t('Subtitles'),
    }))
    // Without ffmpeg, subtitles are put on the film as it is. They go first, so
    // the film can have them while it is still uploading.
    const subsFirst = !canMerge && subs.length > 0
    const parts = [
      ...(subsFirst ? subtitleParts : []),
      { file: files.video, kind: 'video' as const, label: t('Video') },
      ...(files.audio ? [{ file: files.audio, kind: 'audio' as const, label: t('Sound') }] : []),
      ...(subsFirst ? [] : subtitleParts),
    ]
    const ids = { video: '', audio: undefined as string | undefined, subtitle: [] as string[] }
    const total = parts.reduce((n, p) => n + p.file.size, 0)
    // A single MP4 every browser plays needs no work on the server, so the
    // room can start watching while the rest is on its way.
    let queued: Promise<boolean> | null = null
    // Whether the subtitles are on the film; if not, they are tried again once it is complete.
    let attached: Promise<boolean> | null = null
    let attachFailed = false
    const onEarly = (e: EarlyProgress, share: number) => {
      const { info } = e
      if (queued || (canMerge && info && (!info.video_ok || !info.audio_ok || (info.kbps ?? 0) > HEAVY_KBPS))) return
      if (subsFirst) {
        attached ??= attachSubtitles(
          ctrl.slug,
          ctrl.token,
          { video: e.id, subtitles: ids.subtitle, subtitle_offset: Number(subtitleOffset) || 0 },
          controller.signal,
        ).then(
          () => true,
          () => {
            attachFailed = true
            startEarly.current = null
            setEarly(null)
            return false
          },
        )
        if (attachFailed) return
      }
      const start = () => {
        startEarly.current = null
        if (queued || controller.signal.aborted) return
        queued = (async () => {
          if (attached && !(await attached)) return false
          if (controller.signal.aborted) return false
          try {
            await ctrl.queueAddUpload(e.id)
          } catch {
            // Queued the usual way once it is complete.
            return false
          }
          setEarly({ on: true, atPct: 0, canStart: false })
          return true
        })()
      }
      if (canStartEarly(e, share)) {
        start()
      } else {
        const canStart = e.playable >= EARLY_SECONDS
        startEarly.current = canStart ? start : null
        setEarly({
          on: false,
          atPct: Math.ceil(earlyStartShare(e, share) * 100),
          canStart,
        })
      }
    }
    try {
      let info: MediaInfo | undefined
      let done = 0
      for (const part of parts) {
        let sent = 0
        setStage({ kind: 'upload', label: part.label, sent: done, total })
        const up = await uploadVideo(
          ctrl.slug,
          ctrl.token,
          part.file,
          (p) => {
            sent = p.sent
            setStage({
              kind: 'upload',
              label: part.label,
              sent: done + p.sent,
              total,
            })
          },
          controller.signal,
          part.kind,
          parts.length === 1 || subsFirst ? (e) => onEarly(e, sent / part.file.size) : undefined,
        )
        done += part.file.size
        if (part.kind === 'subtitle') ids.subtitle.push(up.id)
        else ids[part.kind] = up.id
        if (part.kind === 'video') info = up.info
      }
      startEarly.current = null
      if (!canMerge && info && !(info.video_ok && info.audio_ok)) {
        toast(t('Some browsers may not play this file. MP4 with H.264 and AAC works everywhere.'), 'error')
      }
      if (queued && (await queued)) {
        toast(t('Upload complete: {name}', { name: files.video.name }))
        reset()
        setOpen(false)
        return
      }
      let id = ids.video
      const hasSubs = !!attached && (await attached)
      let convert: 'compatible' | 'light' | undefined
      const heavy = (info?.kbps ?? 0) > HEAVY_KBPS
      if (canMerge && info && (!info.video_ok || heavy)) {
        const choice = await ask(info)
        if (!choice || controller.signal.aborted) return
        if (choice !== 'as_is') convert = choice
      }
      const soundNeedsFix = canMerge && !!info && !info.audio_ok
      if (convert || (parts.length > 1 && !hasSubs) || !playsAsIs(files.video) || soundNeedsFix) {
        setStage({ kind: 'merge', converting: !!convert })
        id = await mergeUploads(
          ctrl.slug,
          ctrl.token,
          {
            video: id,
            audio: ids.audio,
            subtitles: ids.subtitle.length ? ids.subtitle : undefined,
            convert,
            audio_offset: Number(audioOffset) || 0,
            subtitle_offset: Number(subtitleOffset) || 0,
          },
          controller.signal,
          (progress) => setStage({ kind: 'merge', converting: !!convert, progress }),
        )
      }
      await ctrl.queueAddUpload(id)
      toast(t('"{name}" is in the queue', { name: files.video.name }))
      reset()
      setOpen(false)
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = (err as Error).message || t('Upload failed')
        setError(message)
        // The panel may be closed: say it where it is seen.
        toast(t('Upload stopped: {reason}', { reason: message }), 'error')
        // Nothing can go on from here, so what was sent is deleted at once.
        controller.abort()
      }
    } finally {
      release?.()
      setStage(null)
      setEarly(null)
      startEarly.current = null
      abort.current = null
      ctrl.setUpload(null)
    }
  }

  const cancel = () => {
    abort.current?.abort()
    decide.current?.(null)
    setStage(null)
    setError(null)
  }

  const pct = stage?.kind === 'upload' && stage.total > 0 ? Math.floor((stage.sent / stage.total) * 100) : 0
  const mergePct = stage?.kind === 'merge' && stage.progress != null ? Math.floor(stage.progress * 100) : null
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(0)
  const busy = !!stage

  return (
    <>
      <input
        ref={quickInput}
        type="file"
        accept={MKV_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) {
            setOpen(true)
            void run({ video: f })
          }
        }}
      />
      <IconButton
        type="button"
        label={busy ? t('Show the upload') : t('Upload a video file (MP4, WebM or MKV)')}
        active={open}
        disabled={!connected && !busy}
        className={busy ? 'tabular text-xs font-bold' : undefined}
        aria-expanded={open}
        onClick={() => (canSubtitle || busy ? setOpen((o) => !o) : quickInput.current?.click())}
      >
        {stage?.kind === 'upload' ? `${pct}%` : <Upload className={cx('size-4', busy && 'animate-pulse')} />}
      </IconButton>
      {open && (
        <div className="pop-in absolute inset-x-2 top-full z-30 flex flex-col gap-3 rounded-2xl border border-room-line bg-panel p-4 shadow-pop">
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[0.9375rem] font-medium text-room-ink">{t('Play your own video')}</p>
            <IconButton size="sm" type="button" label={busy ? t('Hide (the upload goes on)') : t('Close')} onClick={() => setOpen(false)}>
              <X className="size-4" />
            </IconButton>
          </div>
          {canSubtitle && !busy && (
            <>
              <FilePick
                label={t('Video')}
                hint={canMerge ? t('MP4, WebM, MKV…') : t('MP4, WebM or MKV')}
                accept={canMerge ? MERGE_VIDEO_ACCEPT : MKV_ACCEPT}
                file={video}
                onPick={setVideo}
              />
              {canMerge && (
                <FilePick
                  label={t('Separate sound (optional)')}
                  hint={t('For a silent video: MP3, M4A or sound-only MP4')}
                  accept={MERGE_AUDIO_ACCEPT}
                  file={audio}
                  onPick={setAudio}
                />
              )}
              <SubtitlePick files={subtitles} onChange={setSubtitles} />
              {(audio || subtitles.length > 0) && (
                <details className="text-small text-room-muted">
                  <summary className="cursor-pointer select-none">{t('Out of sync? Shift the timing')}</summary>
                  <div className="flex flex-wrap gap-3 pt-2">
                    {audio && <OffsetField label={t('Sound (seconds)')} value={audioOffset} onChange={setAudioOffset} />}
                    {subtitles.length > 0 && (
                      <OffsetField label={t('Subtitles (seconds)')} value={subtitleOffset} onChange={setSubtitleOffset} />
                    )}
                  </div>
                  <p className="pt-1.5 text-xs">{t('Positive numbers make it come later, negative earlier.')}</p>
                </details>
              )}
              <Button
                tone="dark"
                disabled={!video || !connected}
                icon={<Upload className="size-4" />}
                onClick={() => video && void run({ video, audio, subtitles })}
              >
                {audio || subtitles.length ? t('Combine and play') : t('Upload and play')}
              </Button>
              <p className="text-xs text-room-muted">
                {roomHours
                  ? t('Files stay unlisted and are deleted once the room has been empty for {hours} h.', { hours: roomHours })
                  : t('Files stay unlisted and are deleted after {hours} hours.', { hours })}
              </p>
            </>
          )}
          {stage?.kind === 'choose' && <ChooseConvert info={stage.info} onChoose={(c) => decide.current?.(c)} />}
          {stage && stage.kind !== 'choose' && (
            <div role="status">
              {stage.kind === 'prepare' ? (
                <>
                  <div className="h-1.5 overflow-hidden rounded-full bg-room-line" aria-hidden="true">
                    <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${stage.progress * 100}%` }} />
                  </div>
                  <p className="tabular pt-1.5 text-xs text-room-muted">
                    {t('Turning the MKV into an MP4 on this device… {pct}%', { pct: Math.floor(stage.progress * 100) })}
                  </p>
                </>
              ) : stage.kind === 'upload' ? (
                <>
                  <div className="h-1.5 overflow-hidden rounded-full bg-room-line" aria-hidden="true">
                    <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="tabular pt-1.5 text-xs text-room-muted">
                    {stage.label} ·{' '}
                    {t('Uploading {pct}% · {sent} of {total} MB', {
                      pct,
                      sent: mb(stage.sent),
                      total: mb(stage.total),
                    })}
                  </p>
                  {early?.on && (
                    <p className="pt-1 text-xs font-semibold text-mint-ink">
                      {t('In the queue already: watch while the rest uploads. Keep this tab open.')}
                    </p>
                  )}
                  {early && !early.on && (
                    <p className="pt-1 text-xs text-room-muted">
                      {t('Watching starts by itself at about {pct}%, so the film does not catch up with the upload.', { pct: early.atPct })}
                    </p>
                  )}
                </>
              ) : (
                <>
                  {mergePct == null ? (
                    <div className="h-1.5 animate-pulse rounded-full bg-brand" aria-hidden="true" />
                  ) : (
                    <div className="h-1.5 overflow-hidden rounded-full bg-room-line" aria-hidden="true">
                      <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${mergePct}%` }} />
                    </div>
                  )}
                  <p className="tabular pt-1.5 text-xs text-room-muted">
                    {stage.converting
                      ? mergePct == null
                        ? t('Converting for every browser…')
                        : t('Converting for every browser… {pct}%', {
                            pct: mergePct,
                          })
                      : t('Combining video, sound and subtitles…')}
                  </p>
                  {stage.converting && (
                    <p className="pt-1 text-xs text-room-muted">
                      {t('A long film can take a while. You can keep chatting; leave this open.')}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          {busy && (
            <div className="flex flex-wrap gap-2">
              {early?.canStart && !early.on && (
                <Button size="sm" onClick={() => startEarly.current?.()} icon={<Play className="size-4" />}>
                  {t('Start now anyway')}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={cancel} icon={<X className="size-4" />}>
                {t('Cancel upload')}
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-small text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </>
  )
}

/** Explains what is wrong with the video and offers to convert it. */
function ChooseConvert({ info, onChoose }: { info: MediaInfo; onChoose: (c: Choice) => void }) {
  const t = useT()
  const mbps = info.kbps ? (info.kbps / 1000).toFixed(1) : null
  const heavy = (info.kbps ?? 0) > HEAVY_KBPS
  const codec = (info.video_codec ?? '').toUpperCase().replace('HEVC', 'H.265')
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-sun-soft p-3 text-sun-ink" role="group" aria-label={t('This video needs a decision')}>
      {!info.video_ok && (
        <p className="text-small">
          <span className="font-semibold">{t('Some friends may only hear sound.')}</span>{' '}
          {['H264', 'VP8', 'VP9', 'AV1'].includes(codec)
            ? t('This video is 10-bit {codec}, which Chrome, Firefox and many phones can not show.', { codec })
            : t('This video is {codec}, which Chrome, Firefox and many phones can not show.', { codec: codec || '?' })}
        </p>
      )}
      {heavy && mbps && (
        <p className="text-small">
          <span className="font-semibold">{t('Heavy file: about {mbps} Mbps per person.', { mbps })}</span>{' '}
          {t('Friends on slower internet may keep buffering.')}
        </p>
      )}
      <div className="flex flex-col gap-2">
        {!info.video_ok && (
          <Button size="sm" tone="dark" onClick={() => onChoose('compatible')}>
            {t('Convert for every browser')}
          </Button>
        )}
        <Button size="sm" tone="dark" variant={info.video_ok ? undefined : 'secondary'} onClick={() => onChoose('light')}>
          {t('Make it lighter (720p)')}
        </Button>
        <Button size="sm" tone="dark" variant="ghost" onClick={() => onChoose('as_is')}>
          {t('Play it as it is')}
        </Button>
      </div>
      <p className="text-xs">{t('Converting runs on the server and can take a while for a long film.')}</p>
    </div>
  )
}

/** Up to six subtitle files, one per language; each viewer picks one with CC. */
function SubtitlePick({ files, onChange }: { files: File[]; onChange: (f: File[]) => void }) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const full = files.length >= SUBTITLES_MAX
  return (
    <div className="flex flex-col gap-1.5">
      <input
        ref={input}
        type="file"
        multiple
        accept={MERGE_SUBTITLE_ACCEPT}
        aria-label={t('Subtitles (optional)')}
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          const names = new Set(files.map((f) => f.name))
          onChange([...files, ...picked.filter((f) => !names.has(f.name))].slice(0, SUBTITLES_MAX))
        }}
      />
      <button
        type="button"
        disabled={full}
        onClick={() => input.current?.click()}
        className="flex min-w-0 items-center gap-3 rounded-xl border border-dashed border-room-line bg-panel p-2.5 text-left enabled:hover:border-brand enabled:hover:bg-brand-soft disabled:opacity-60"
      >
        <Captions className={cx('size-5 shrink-0', files.length ? 'text-brand' : 'text-room-muted')} aria-hidden="true" />
        <span className="flex min-w-0 flex-col">
          <span className="text-small font-medium text-room-ink">
            {files.length ? t('Add another language') : t('Subtitles (optional)')}
          </span>
          <span className="text-xs text-room-muted">{t('SRT, VTT or ASS, one per language; each viewer picks one with CC')}</span>
        </span>
      </button>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((f) => (
            <li
              key={f.name}
              className="flex max-w-full items-center gap-1 rounded-full bg-brand-soft py-1 pr-1 pl-3 text-xs font-medium text-brand-ink"
            >
              <span className="truncate" title={f.name}>
                {f.name}
              </span>
              <button
                type="button"
                aria-label={t('Clear {name}', { name: f.name })}
                onClick={() => onChange(files.filter((x) => x !== f))}
                className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-brand/15"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FilePick({
  label,
  hint,
  accept,
  file,
  onPick,
}: {
  label: string
  hint: string
  accept: string
  file: File | null
  onPick: (f: File | null) => void
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex items-center gap-2">
      <input
        ref={input}
        type="file"
        accept={accept}
        aria-label={label}
        className="hidden"
        onChange={(e) => {
          onPick(e.target.files?.[0] ?? null)
          e.target.value = ''
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl border border-dashed border-room-line bg-panel p-2.5 text-left hover:border-brand hover:bg-brand-soft"
      >
        <Film className={cx('size-5 shrink-0', file ? 'text-brand' : 'text-room-muted')} aria-hidden="true" />
        <span className="flex min-w-0 flex-col">
          <span className="text-small font-medium text-room-ink">{label}</span>
          <span className="truncate text-xs text-room-muted" title={file?.name}>
            {file ? `${file.name} · ${fileSize(file.size)}` : hint}
          </span>
        </span>
      </button>
      {file && (
        <IconButton size="sm" type="button" label={t('Clear {name}', { name: label })} onClick={() => onPick(null)}>
          <X className="size-4" />
        </IconButton>
      )}
    </div>
  )
}

const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`)

function OffsetField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2">
      <span>{label}</span>
      <input
        type="number"
        step="0.1"
        min={-600}
        max={600}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="tabular h-9 w-20 rounded-lg border border-room-line bg-panel px-2 text-room-ink focus:border-brand focus:outline-none"
      />
    </label>
  )
}

function SearchSkeleton() {
  const t = useT()
  return (
    <div className="flex flex-col gap-2 p-2" aria-label={t('Searching')}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3">
          <div className="aspect-video w-28 animate-pulse rounded-lg bg-room-line" />
          <div className="flex flex-1 flex-col gap-2 pt-2">
            <div className="h-3 w-4/5 animate-pulse rounded-full bg-room-line" />
            <div className="h-3 w-1/3 animate-pulse rounded-full bg-room-line" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Anything that looks like a URL is treated as a link, not a search. */
function looksLikeLink(v: string): boolean {
  const t = v.trim()
  return /^https?:\/\//i.test(t) || /^(www\.|m\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//i.test(t)
}

type SearchState = {
  status: 'idle' | 'loading' | 'done' | 'error'
  results: SearchResult[]
  error?: string
}

/** Known songs shown while typing. */
const KNOWN_MAX = 5
const NO_SEARCH: SearchState = { status: 'idle', results: [] }

/** Every search counts towards YouTube's small daily limit, so it only runs when asked for. */
function useYouTubeSearch(slug: string, token: string, query: string) {
  const [state, setState] = useState<SearchState & { query: string }>({
    ...NO_SEARCH,
    query: '',
  })
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  const ask = (q: string) => {
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    setState({ query: q, status: 'loading', results: [] })
    api
      .search(slug, token, q, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setState({ query: q, status: 'done', results: r.results })
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setState({
          query: q,
          status: 'error',
          results: [],
          error: err instanceof ApiError ? err.message : translate('Search failed'),
        })
      })
  }
  // An answer belongs to the words it was asked for.
  return { search: state.query === query ? state : NO_SEARCH, ask }
}

function VideoRow({ item, handle, current = false }: { item: QueueItem; handle?: ReactNode; current?: boolean }) {
  const t = useT()
  const ctrl = useController()
  const canControl = useCanControl()
  const self = useSelf()
  const queueMode = useRoom((s) => s.room?.settings.queue_mode)
  const upload = useRoom((s) => (item.media_url ? s.uploads.find((u) => u.video_id === item.video_id) : undefined))
  const toast = useToast()
  const remove = () => {
    ctrl.queueRemove(item.id)
    toast(t('Removed: {title}', { title: item.title }), 'info', { label: t('Undo'), about: item.id, onClick: () => ctrl.queueRestore(item.id) })
  }
  const canRemove = !current && (!!self?.is_host || (queueMode === 'everyone' && item.added_by === self?.id))

  return (
    <div className={cx('group flex gap-3 rounded-2xl p-2 transition-colors', current ? 'bg-brand-soft' : 'bg-panel hover:bg-raised')}>
      <div className="relative w-28 shrink-0 self-center">
        {item.thumbnail_url ? (
          <img src={item.thumbnail_url} alt="" loading="lazy" className="aspect-video w-full rounded-lg bg-room-line object-cover" />
        ) : (
          <span className="grid aspect-video w-full place-items-center rounded-lg bg-room-line text-room-muted" aria-hidden="true">
            <Film className="size-6" />
          </span>
        )}
        {!current && canControl && (
          <button
            type="button"
            aria-label={t('Play "{title}" now', { title: item.title })}
            title={t('Play "{title}" now', { title: item.title })}
            onClick={() => ctrl.queuePlay(item.id)}
            className="absolute inset-0 grid place-items-center rounded-lg opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100"
          >
            <span className="grid size-8 place-items-center rounded-full bg-black/65 text-white">
              <Play className="size-4 fill-current" />
            </span>
          </button>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <p className="line-clamp-2 text-[0.9375rem] font-semibold leading-snug text-room-ink" title={item.title}>
          {item.title}
        </p>
        {item.author && <p className="truncate pt-0.5 text-small text-room-muted">{item.author}</p>}
        <AddedBy item={item} className="pt-1 text-small" />
        {upload && (
          <div className="pt-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-room-line" aria-hidden="true">
              <div
                className={cx('h-full rounded-full', upload.stalled ? 'bg-danger' : 'bg-brand')}
                style={{ width: `${Math.max(2, upload.percent)}%` }}
              />
            </div>
            <p className={cx('tabular pt-1 text-xs font-semibold', upload.stalled ? 'text-danger' : 'text-room-muted')}>
              {upload.stalled ? t('Upload stopped at {pct}%', { pct: upload.percent }) : t('Uploading: {pct}%', { pct: upload.percent })}
            </p>
          </div>
        )}
      </div>
      {(canRemove || handle) && (
        <div className="flex shrink-0 items-center">
          {canRemove && (
            <IconButton size="sm" label={t('Remove "{title}"', { title: item.title })} onClick={remove}>
              <Trash2 className="size-4" />
            </IconButton>
          )}
          {handle}
        </div>
      )}
    </div>
  )
}
