import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowUp, Check, Film, ListPlus, Play, Plus, Search, Upload, X } from 'lucide-react'
import { Button, IconButton } from '../../components/Button'
import { useToast } from '../../components/Toast'
import { useCanControl, useController, useRoom, useSelf } from '../../room/context'
import type { QueueItem } from '../../realtime/protocol'
import { parseYouTubeId, playlistIdOf } from '../../lib/youtube'
import { cx, formatTime } from '../../lib/format'
import { api, ApiError, type SearchResult } from '../../lib/api'
import {
  MERGE_AUDIO_ACCEPT,
  MERGE_SUBTITLE_ACCEPT,
  MERGE_VIDEO_ACCEPT,
  UPLOAD_ACCEPT,
  mergeUploads,
  playsAsIs,
  uploadVideo,
} from '../../lib/upload'
import { translate, useT } from '../../i18n'

export function QueuePanel() {
  const t = useT()
  const queue = useRoom((s) => s.queue)
  const playback = useRoom((s) => s.playback)
  const synced = useRoom((s) => s.synced)
  const now = playback?.item && playback.status !== 'idle' ? playback.item : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <AddVideoForm />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {!synced ? (
          <div className="mt-3 h-20 animate-pulse bg-night-3" aria-label={t('Loading queue')} />
        ) : (
          <>
            {now && (
              <section aria-label={t('Now playing')} className="pt-3">
                <h3 className="pb-2 text-small text-haze">{playback?.status === 'ended' ? t('Last played') : t('Now playing')}</h3>
                <VideoRow item={now} current />
              </section>
            )}
            <section aria-label={t('Up next')} className="pt-4">
              <h3 className="pb-2 text-small text-haze">{t('Up next')}{queue.length > 0 ? ` · ${queue.length}` : ''}</h3>
              {queue.length === 0 ? (
                <p className="text-haze">{t('The queue is empty. Add a link above and it plays after the current video.')}</p>
              ) : (
                <ol className="flex flex-col gap-2">
                  {queue.map((item, i) => (
                    <li key={item.id}>
                      <VideoRow item={item} index={i} />
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}

function AddVideoForm() {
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
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [added, setAdded] = useState<Set<string>>(() => new Set())
  const allowed = queueMode !== 'host_only' || !!self?.is_host

  const isLink = looksLikeLink(value)
  const playlistId = isLink ? playlistIdOf(value) : null
  const query = !isLink && searchEnabled ? value.trim() : ''
  const search = useYouTubeSearch(ctrl.slug, ctrl.token, query)
  const results = search.results
  const showList = open && query.length >= 2

  const add = async (url: string, videoId?: string) => {
    setBusy(true)
    setError(null)
    try {
      await ctrl.queueAdd(url)
      if (videoId) setAdded((a) => new Set(a).add(videoId))
      else setValue('')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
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

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!value.trim()) return
    if (showList && active >= 0 && results[active]) {
      const r = results[active]
      void add(`https://www.youtube.com/watch?v=${r.video_id}`, r.video_id)
      return
    }
    if (!parseYouTubeId(value)) {
      // A playlist page link has no single video in it.
      if (playlistId) {
        if (playlistImport) void addPlaylist()
        else setError(t("Playlist import isn't set up on this server. Add the videos one by one."))
        return
      }
      setError(searchEnabled ? t('Pick a video from the results, or paste a YouTube link.') : t("That doesn't look like a YouTube video link."))
      return
    }
    void add(value.trim())
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!showList || results.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => (i + 1) % results.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (i <= 0 ? results.length - 1 : i - 1))
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  if (!allowed) {
    return <p className="bg-night-2 px-3 py-3 text-small text-haze">{t('Only the host can add videos in this room.')}</p>
  }

  const activeId = showList && active >= 0 && results[active] ? `search-opt-${results[active].video_id}` : undefined

  return (
    <div className="relative z-20 bg-night-2 p-2">
      <form onSubmit={submit} noValidate className="flex gap-2">
        <label htmlFor="queue-url" className="sr-only">
          {searchEnabled ? t('Search YouTube or paste a link') : t('YouTube link')}
        </label>
        <div className="relative min-w-0 flex-1">
          {searchEnabled && !isLink && <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-haze" aria-hidden="true" />}
          <input
            id="queue-url"
            type="text"
            autoComplete="off"
            spellCheck={false}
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
            placeholder={searchEnabled ? t('Search YouTube or paste a link') : t('Paste a YouTube link')}
            aria-invalid={!!error}
            aria-describedby={error ? 'queue-error' : undefined}
            className={cx(
              'h-11 w-full bg-night-3 pr-3 text-[0.9375rem] text-fog placeholder:text-haze focus:outline-none focus-visible:outline-2 focus-visible:outline-biro-bright',
              searchEnabled && !isLink ? 'pl-9' : 'pl-3',
            )}
          />
        </div>
        <Button type="submit" tone="dark" loading={busy && !showList} disabled={!connected || !value.trim()} icon={<Plus className="size-4" />}>
          {t('Add')}
        </Button>
        <UploadButton />
      </form>
      {playlistId && playlistImport && parseYouTubeId(value) && (
        <div className="flex flex-wrap items-center gap-2 px-1 pt-2 text-small text-haze">
          <span className="flex-1">{t('This link is part of a playlist.')}</span>
          <Button size="sm" tone="dark" variant="secondary" disabled={!connected || busy} onClick={() => void addPlaylist()} icon={<ListPlus className="size-4" />}>
            {t('Add the whole playlist')}
          </Button>
        </div>
      )}
      {error && (
        <p id="queue-error" role="alert" className="px-1 pt-2 text-small text-alarm">
          {error}
        </p>
      )}
      {showList && (
        <div className="pop-in absolute inset-x-2 top-full z-30 max-h-[min(60vh,28rem)] overflow-y-auto bg-night-3 shadow-[0_18px_40px_rgba(0,0,0,0.55)] scrollbar-thin">
          {search.status === 'loading' && results.length === 0 && <SearchSkeleton />}
          {search.status === 'error' && <p className="p-3 text-small text-alarm">{search.error}</p>}
          {search.status === 'done' && results.length === 0 && <p className="p-3 text-small text-haze">{t('No playable videos found for "{query}".', { query })}</p>}
          {results.length > 0 && (
            <ul id="search-results" role="listbox" aria-label={t('YouTube results')} className={cx(search.status === 'loading' && 'opacity-60')}>
              {results.map((r, i) => {
                const done = added.has(r.video_id)
                return (
                  <li
                    key={r.video_id}
                    id={`search-opt-${r.video_id}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => !done && void add(`https://www.youtube.com/watch?v=${r.video_id}`, r.video_id)}
                    className={cx('flex cursor-pointer gap-3 p-2', i === active ? 'bg-night-4' : '')}
                  >
                    <span className="relative aspect-video w-28 shrink-0 bg-night-2">
                      <img src={r.thumbnail_url} alt="" loading="lazy" className="size-full object-cover" />
                      <span className="tabular absolute right-1 bottom-1 bg-black/80 px-1 text-xs text-white">
                        {r.is_live ? t('Live') : r.duration ? formatTime(r.duration) : ''}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col justify-center">
                      <span className="line-clamp-2 text-[0.9375rem] leading-snug font-medium text-fog">{r.title}</span>
                      <span className="truncate pt-0.5 text-small text-haze">{r.channel}</span>
                    </span>
                    <span className="grid w-8 shrink-0 place-items-center text-haze" aria-hidden="true">
                      {done ? <Check className="size-4 text-biro-bright" /> : <Plus className="size-4" />}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="px-3 py-2 text-xs text-haze">{t('Results from YouTube. Only videos that can play here are shown.')}</p>
        </div>
      )}
    </div>
  )
}

type Stage = { kind: 'upload'; label: string; sent: number; total: number } | { kind: 'merge' }

/**
 * Sends a video file to the server, then queues it for everyone. When the
 * server can merge (ffmpeg), the sound and subtitles may come as separate
 * files: they are combined first.
 */
function UploadButton() {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const enabled = useRoom((s) => !!s.limits?.uploads)
  const canMerge = useRoom((s) => !!s.limits?.merge)
  const connected = useRoom((s) => s.status === 'open')
  const quickInput = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)
  const [open, setOpen] = useState(false)
  const [video, setVideo] = useState<File | null>(null)
  const [audio, setAudio] = useState<File | null>(null)
  const [subtitle, setSubtitle] = useState<File | null>(null)
  const [audioOffset, setAudioOffset] = useState('0')
  const [subtitleOffset, setSubtitleOffset] = useState('0')
  const [stage, setStage] = useState<Stage | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  if (!enabled) return null

  const reset = () => {
    setVideo(null)
    setAudio(null)
    setSubtitle(null)
    setAudioOffset('0')
    setSubtitleOffset('0')
  }

  const run = async (files: { video: File; audio?: File | null; subtitle?: File | null }) => {
    const controller = new AbortController()
    abort.current = controller
    setError(null)
    const parts = [
      { file: files.video, kind: 'video' as const, label: t('Video') },
      ...(files.audio ? [{ file: files.audio, kind: 'audio' as const, label: t('Sound') }] : []),
      ...(files.subtitle ? [{ file: files.subtitle, kind: 'subtitle' as const, label: t('Subtitles') }] : []),
    ]
    const total = parts.reduce((n, p) => n + p.file.size, 0)
    try {
      const ids: string[] = []
      let done = 0
      for (const part of parts) {
        setStage({ kind: 'upload', label: part.label, sent: done, total })
        const id = await uploadVideo(
          ctrl.slug,
          ctrl.token,
          part.file,
          (p) => setStage({ kind: 'upload', label: part.label, sent: done + p.sent, total }),
          controller.signal,
          part.kind,
        )
        done += part.file.size
        ids.push(id)
      }
      let id = ids[0]!
      if (parts.length > 1 || !playsAsIs(files.video)) {
        setStage({ kind: 'merge' })
        id = await mergeUploads(
          ctrl.slug,
          ctrl.token,
          {
            video: id,
            audio: files.audio ? ids[1] : undefined,
            subtitle: files.subtitle ? ids[ids.length - 1] : undefined,
            audio_offset: Number(audioOffset) || 0,
            subtitle_offset: Number(subtitleOffset) || 0,
          },
          controller.signal,
        )
      }
      await ctrl.queueAddUpload(id)
      toast(t('"{name}" is in the queue', { name: files.video.name }))
      reset()
      setOpen(false)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message || t('Upload failed'))
    } finally {
      setStage(null)
      abort.current = null
    }
  }

  const cancel = () => {
    abort.current?.abort()
    setStage(null)
    setError(null)
  }

  const pct = stage?.kind === 'upload' && stage.total > 0 ? Math.floor((stage.sent / stage.total) * 100) : 0
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(0)
  const busy = !!stage

  return (
    <>
      <input
        ref={quickInput}
        type="file"
        accept={UPLOAD_ACCEPT}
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
        label={t('Upload a video file (MP4 or WebM)')}
        active={open}
        disabled={!connected || busy}
        onClick={() => (canMerge ? setOpen((o) => !o) : quickInput.current?.click())}
      >
        <Upload className="size-4" />
      </IconButton>
      {open && (
        <div className="pop-in absolute inset-x-2 top-full z-30 flex flex-col gap-3 bg-night-3 p-3 shadow-[0_18px_40px_rgba(0,0,0,0.55)]">
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[0.9375rem] font-medium text-fog">{t('Play your own video')}</p>
            <IconButton size="sm" type="button" label={busy ? t('Cancel upload') : t('Close')} onClick={() => (busy ? cancel() : setOpen(false))}>
              <X className="size-4" />
            </IconButton>
          </div>
          {canMerge && !busy && (
            <>
              <FilePick label={t('Video')} hint={t('MP4, WebM, MKV…')} accept={MERGE_VIDEO_ACCEPT} file={video} onPick={setVideo} />
              <FilePick label={t('Separate sound (optional)')} hint={t('For a silent video: MP3, M4A or sound-only MP4')} accept={MERGE_AUDIO_ACCEPT} file={audio} onPick={setAudio} />
              <FilePick label={t('Subtitles (optional)')} hint={t('SRT, VTT or ASS; viewers turn them on with CC')} accept={MERGE_SUBTITLE_ACCEPT} file={subtitle} onPick={setSubtitle} />
              {(audio || subtitle) && (
                <details className="text-small text-haze">
                  <summary className="cursor-pointer select-none">{t('Out of sync? Shift the timing')}</summary>
                  <div className="flex flex-wrap gap-3 pt-2">
                    {audio && <OffsetField label={t('Sound (seconds)')} value={audioOffset} onChange={setAudioOffset} />}
                    {subtitle && <OffsetField label={t('Subtitles (seconds)')} value={subtitleOffset} onChange={setSubtitleOffset} />}
                  </div>
                  <p className="pt-1.5 text-xs">{t('Positive numbers make it come later, negative earlier.')}</p>
                </details>
              )}
              <Button tone="dark" disabled={!video || !connected} icon={<Upload className="size-4" />} onClick={() => video && void run({ video, audio, subtitle })}>
                {audio || subtitle ? t('Combine and play') : t('Upload and play')}
              </Button>
            </>
          )}
          {stage && (
            <div role="status">
              {stage.kind === 'upload' ? (
                <>
                  <div className="h-1.5 bg-night-4" aria-hidden="true">
                    <div className="h-full bg-biro-bright transition-[width]" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="tabular pt-1.5 text-xs text-haze">
                    {stage.label} · {t('Uploading {pct}% · {sent} of {total} MB', { pct, sent: mb(stage.sent), total: mb(stage.total) })}
                  </p>
                </>
              ) : (
                <>
                  <div className="h-1.5 animate-pulse bg-biro-bright" aria-hidden="true" />
                  <p className="pt-1.5 text-xs text-haze">{t('Combining video, sound and subtitles…')}</p>
                </>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-small text-alarm">
              {error}
            </p>
          )}
        </div>
      )}
    </>
  )
}

function FilePick({ label, hint, accept, file, onPick }: { label: string; hint: string; accept: string; file: File | null; onPick: (f: File | null) => void }) {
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
        className="flex min-w-0 flex-1 items-center gap-3 bg-night-2 p-2.5 text-left hover:bg-night-4"
      >
        <Film className={cx('size-5 shrink-0', file ? 'text-biro-bright' : 'text-haze')} aria-hidden="true" />
        <span className="flex min-w-0 flex-col">
          <span className="text-small font-medium text-fog">{label}</span>
          <span className="truncate text-xs text-haze" title={file?.name}>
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
        className="tabular h-9 w-20 bg-night-2 px-2 text-fog focus:outline-none focus-visible:outline-2 focus-visible:outline-biro-bright"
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
          <div className="aspect-video w-28 animate-pulse bg-night-4" />
          <div className="flex flex-1 flex-col gap-2 pt-2">
            <div className="h-3 w-4/5 animate-pulse bg-night-4" />
            <div className="h-3 w-1/3 animate-pulse bg-night-4" />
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

type SearchState = { status: 'idle' | 'loading' | 'done' | 'error'; results: SearchResult[]; error?: string }

/** Debounced, cancellable search; keeps previous results visible while typing. */
function useYouTubeSearch(slug: string, token: string, query: string): SearchState {
  const [state, setState] = useState<SearchState>({ status: 'idle', results: [] })
  useEffect(() => {
    if (query.length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, status: 'loading' }))
      api
        .search(slug, token, query, controller.signal)
        .then((r) => setState({ status: 'done', results: r.results }))
        .catch((err) => {
          if (controller.signal.aborted) return
          setState({ status: 'error', results: [], error: err instanceof ApiError ? err.message : translate('Search failed') })
        })
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [slug, token, query])
  return query.length < 2 ? { status: 'idle', results: [] } : state
}

function VideoRow({ item, index, current = false }: { item: QueueItem; index?: number; current?: boolean }) {
  const t = useT()
  const ctrl = useController()
  const canControl = useCanControl()
  const self = useSelf()
  const queueMode = useRoom((s) => s.room?.settings.queue_mode)
  const canRemove = !current && (!!self?.is_host || (queueMode === 'everyone' && item.added_by === self?.id))

  return (
    <div className={cx('group flex gap-3 p-2', current ? 'bg-night-3' : 'bg-night-2 hover:bg-night-3')}>
      {item.thumbnail_url ? (
        <img src={item.thumbnail_url} alt="" loading="lazy" className="aspect-video w-28 shrink-0 bg-night-4 object-cover" />
      ) : (
        <span className="grid aspect-video w-28 shrink-0 place-items-center bg-night-4 text-haze" aria-hidden="true">
          <Film className="size-6" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <p className="line-clamp-2 text-[0.9375rem] font-medium leading-snug text-fog" title={item.title}>
          {item.title}
        </p>
        <p className="truncate pt-0.5 text-small text-haze">
          {item.author ? `${item.author} · ` : ''}{t('added by {name}', { name: item.added_by_name })}
        </p>
      </div>
      {!current && (
        <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
          {canControl && (
            <IconButton size="sm" label={t('Play "{title}" now', { title: item.title })} onClick={() => ctrl.queuePlay(item.id)}>
              <Play className="size-4" />
            </IconButton>
          )}
          {canControl && index !== undefined && index > 0 && (
            <IconButton size="sm" label={t('Move "{title}" up', { title: item.title })} onClick={() => ctrl.queueMove(item.id, index - 1)}>
              <ArrowUp className="size-4" />
            </IconButton>
          )}
          {canRemove && (
            <IconButton size="sm" label={t('Remove "{title}"', { title: item.title })} onClick={() => ctrl.queueRemove(item.id)}>
              <X className="size-4" />
            </IconButton>
          )}
        </div>
      )}
    </div>
  )
}
