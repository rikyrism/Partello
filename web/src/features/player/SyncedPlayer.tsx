// The room's player: the YouTube IFrame player, or a plain <video> for
// uploaded files (see filePlayer.ts). The server's playback state is the
// truth; this component makes the local player follow it, and turns the
// user's own clicks on the player's controls into room commands when they
// are allowed to.
//
// Loop prevention:
//  * programmatic changes open a short "suppress" window during which player
//    events are not treated as user intent;
//  * player events count as user intent only while the player has focus
//    (the user clicked into it);
//  * the server's echo of our own command is applied idempotently (no seek
//    when already within tolerance).

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CloudUpload, Lock, Maximize, Minimize, Pause, Play, RefreshCw, SkipForward, Timer, Volume2 } from 'lucide-react'
import type { Playback, QueueItem, SubtitleTrack } from '../../realtime/protocol'
import { useCanControl, useController, useRoom } from '../../room/context'
import { useToast } from '../../components/Toast'
import { useCall } from '../call/CallProvider'
import { translate, useI18n, useT } from '../../i18n'
import { Button, IconButton } from '../../components/Button'
import { CouchFriends } from '../../components/Doodles'
import { cx, formatTime } from '../../lib/format'
import { DRIFT_TOLERANCE, decideCorrection, detectJump, expectedPosition, playerErrorMessage } from './syncMath'
import { YTState, loadYouTubeApi, type YTPlayer } from './youtubeApi'
import { FilePlayer } from './filePlayer'
import { ReactionOverlay, ReactionPicker } from '../reactions/Reactions'
import { SkipVoteButton } from './SkipVote'
import { AskHostButton, askLabel, useAskHost, useHostAsks } from './AskHost'
import { CountdownOverlay } from './Countdown'
import { useWakeLock } from './useWakeLock'
import { CinemaButton } from '../theater/CinemaOverlay'

const POLL_MS = 500
const playerLanguage = (navigator.language || 'en').split('-')[0] ?? 'en'
type Blocked = 'none' | 'muted' | 'needs_click'

export interface TheaterProps {
  /** Fill the available height instead of keeping 16:9 (theater mode). */
  fill?: boolean
  /** Extra layer over the video, e.g. the theater chat. */
  overlay?: ReactNode
  theater?: boolean
  onToggleTheater?: () => void
  /** Cinema mode: only the film; Partello's own bar is hidden. */
  cinema?: boolean
  onToggleCinema?: () => void
  /** Call buttons, shown in the control bar. */
  call?: ReactNode
  /** Size limits for the picture; the bar below keeps the full width. */
  videoClassName?: string
  videoStyle?: CSSProperties
}

export function SyncedPlayer({
  fill = false,
  overlay,
  theater = false,
  onToggleTheater,
  cinema = false,
  onToggleCinema,
  call: callControls,
  videoClassName,
  videoStyle,
}: TheaterProps = {}) {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const playback = useRoom((s) => s.playback)
  const canControl = useCanControl()

  const hostRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const ytRef = useRef<YTPlayer | null>(null)
  const fileRef = useRef<FilePlayer | null>(null)
  /** Whichever of the two players shows the current item. */
  const playerRef = useRef<YTPlayer | null>(null)
  const [ytReady, setYtReady] = useState(false)
  const [fileReady, setFileReady] = useState(false)
  const isFile = !!playback?.item?.media_url
  const ready = isFile ? fileReady : ytReady
  const [loadError, setLoadError] = useState<string | null>(null)
  const [videoError, setVideoError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked>('none')
  const [localDuration, setLocalDuration] = useState<number | null>(null)

  // Latest values for imperative callbacks.
  const playbackRef = useRef<Playback | null>(playback)
  const canControlRef = useRef(canControl)
  const loadedItemRef = useRef<string | null>(null)
  const suppressUntilRef = useRef(0)
  const lastCorrectionRef = useRef(0)
  const durationReportedRef = useRef<string | null>(null)
  const sampleRef = useRef<{ time: number; at: number; playing: boolean } | null>(null)
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const blockedRef = useRef<Blocked>('none')

  useEffect(() => {
    playbackRef.current = playback
  }, [playback])
  useEffect(() => {
    canControlRef.current = canControl
  }, [canControl])
  useEffect(() => {
    blockedRef.current = blocked
  }, [blocked])

  const suppress = (ms: number) => {
    suppressUntilRef.current = Date.now() + ms
    sampleRef.current = null
  }

  const iframeFocused = () => {
    const p = playerRef.current
    if (!p) return false
    return p instanceof FilePlayer ? p.hasUserFocus() : document.activeElement === p.getIframe()
  }

  const reportDuration = useCallback(() => {
    const p = playerRef.current
    const item = playbackRef.current?.item
    if (!p || !item) return
    const d = p.getDuration()
    if (d > 0) {
      setLocalDuration(d)
      if (durationReportedRef.current !== item.id) {
        durationReportedRef.current = item.id
        ctrl.reportDuration(item.id, d)
      }
    }
  }, [ctrl])

  /** If the browser refused to autoplay, fall back to muted, then to a click. */
  const checkAutoplay = useCallback(() => {
    clearTimeout(autoplayTimerRef.current)
    autoplayTimerRef.current = setTimeout(() => {
      const p = playerRef.current
      if (!p || playbackRef.current?.status !== 'playing') return
      const state = p.getPlayerState()
      if (state === YTState.PLAYING || state === YTState.BUFFERING) return
      if (p.isMuted()) {
        setBlocked('needs_click')
        return
      }
      p.mute()
      p.playVideo()
      setBlocked('muted')
      autoplayTimerRef.current = setTimeout(() => {
        const s = playerRef.current?.getPlayerState()
        if (playbackRef.current?.status === 'playing' && s !== YTState.PLAYING && s !== YTState.BUFFERING) setBlocked('needs_click')
      }, 2000)
    }, 2000)
  }, [])

  /** Make the local player match the room. */
  const apply = useCallback(() => {
    const pb = playbackRef.current
    if (!pb) return
    const wanted = pb.item?.media_url ? fileRef.current : pb.item ? ytRef.current : playerRef.current
    if (wanted !== playerRef.current) {
      playerRef.current?.pauseVideo()
      playerRef.current = wanted
      loadedItemRef.current = null
    }
    const p = playerRef.current
    if (!p) return
    if (!pb.item || pb.status === 'idle') {
      if (loadedItemRef.current) {
        p.pauseVideo()
        loadedItemRef.current = null
      }
      return
    }
    const target = expectedPosition(pb, ctrl.clock.now())

    if (pb.item.id !== loadedItemRef.current) {
      loadedItemRef.current = pb.item.id
      setVideoError(null)
      setLocalDuration(null)
      suppress(2000)
      if (pb.status === 'playing') {
        p.loadVideoById({ videoId: source(pb.item), startSeconds: target })
        checkAutoplay()
      } else {
        p.cueVideoById({ videoId: source(pb.item), startSeconds: target })
      }
      return
    }

    const state = p.getPlayerState()
    const current = p.getCurrentTime()
    suppress(900)
    if (pb.status === 'playing') {
      if (Math.abs(current - target) > DRIFT_TOLERANCE) p.seekTo(target, true)
      if (state !== YTState.PLAYING && state !== YTState.BUFFERING) {
        p.playVideo()
        checkAutoplay()
      }
    } else {
      if (state === YTState.PLAYING || state === YTState.BUFFERING) p.pauseVideo()
      if (Math.abs(current - target) > 0.5) {
        // seekTo on a cued video would start it, so re-cue at the new spot instead.
        if (state === YTState.CUED || state === YTState.UNSTARTED) {
          p.cueVideoById({ videoId: source(pb.item), startSeconds: target })
        } else {
          p.seekTo(target, true)
        }
      }
    }
    lastCorrectionRef.current = Date.now()
  }, [ctrl, checkAutoplay])

  useHostAsks()
  const ask = useAskHost()
  const askRef = useRef(ask)
  useEffect(() => {
    askRef.current = ask
  })

  // Create the YouTube player once.
  useEffect(() => {
    let cancelled = false
    const host = hostRef.current
    if (!host) return
    const mount = document.createElement('div')
    host.appendChild(mount)

    loadYouTubeApi()
      .then((YT) => {
        if (cancelled) return
        ytRef.current = new YT.Player(mount, {
          width: '100%',
          height: '100%',
          playerVars: {
            controls: 1,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
            // YouTube's own menus (quality, subtitles) and default caption
            // language follow each viewer's browser language.
            hl: playerLanguage,
            cc_lang_pref: playerLanguage,
          },
          events: {
            onReady: () => {
              if (!cancelled) setYtReady(true)
            },
            onAutoplayBlocked: () => {
              const p = ytRef.current
              if (p && p === playerRef.current && !p.isMuted()) {
                p.mute()
                p.playVideo()
                setBlocked('muted')
              }
            },
            onError: (e) => e.target === playerRef.current && setVideoError(translate(playerErrorMessage(e.data))),
            onPlaybackRateChange: (e) => keepNormalSpeed(e.target, e.data),
            onStateChange: (e) => e.target === playerRef.current && onStateChange(e.data),
          },
        })
      })
      .catch((err: Error) => setLoadError(err.message))

    // Speed is not shared across the room, so a faster local player would
    // drift away from everyone else. Keep it at 1x and say why.
    function keepNormalSpeed(p: YTPlayer, rate: number) {
      if (rate !== 1) {
        p.setPlaybackRate(1)
        toast(translate('Playback speed stays at 1× so everyone keeps watching together'))
      }
    }

    // The <video> for uploads exists from the start, so it is ready at once.
    const video = videoRef.current
    if (video) {
      const file: FilePlayer = new FilePlayer(video, {
        onStateChange: (state) => file === playerRef.current && onStateChange(state),
        onError: (message) => file === playerRef.current && setVideoError(translate(message)),
        onPlaybackRateChange: (rate) => keepNormalSpeed(file, rate),
        onUserSeek: (seconds) => {
          if (file !== playerRef.current || !playbackRef.current?.item) return
          if (canControlRef.current) {
            ctrl.control('seek', seconds)
            suppress(900)
            lastCorrectionRef.current = Date.now()
          } else {
            toast(translate('Only the host can control playback in this room'))
            apply()
          }
        },
      })
      fileRef.current = file
      setFileReady(true)
    }

    function onStateChange(state: number) {
      const p = playerRef.current
      const pb = playbackRef.current
      if (!p || !pb?.item) return
      if (state === YTState.PLAYING || state === YTState.CUED) reportDuration()
      if (state === YTState.PLAYING && blockedRef.current === 'needs_click') setBlocked(p.isMuted() ? 'muted' : 'none')
      if (state === YTState.ENDED) {
        ctrl.reportEnded(pb.item.id)
        return
      }
      if (Date.now() < suppressUntilRef.current || !iframeFocused()) return

      // The user clicked play/pause on the YouTube controls.
      const wantsPlay = state === YTState.PLAYING && pb.status !== 'playing'
      const wantsPause = state === YTState.PAUSED && pb.status === 'playing'
      if (!wantsPlay && !wantsPause) return
      if (canControlRef.current) {
        ctrl.control(wantsPlay ? 'play' : 'pause', p.getCurrentTime())
        suppress(900)
      } else {
        const wish = wantsPlay ? 'play' : 'pause'
        toast(translate('Only the host can control playback in this room'), 'info', {
          label: askLabel(ctrl, wish),
          onClick: () => askRef.current(wish),
        })
        apply()
      }
    }

    return () => {
      cancelled = true
      clearTimeout(autoplayTimerRef.current)
      ytRef.current?.destroy()
      ytRef.current = null
      fileRef.current?.destroy()
      fileRef.current = null
      playerRef.current = null
      loadedItemRef.current = null
      host.replaceChildren()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // While friends talk in the call, the video gives way so voices stay clear.
  // Each viewer picks how much (off / light / strong); the change fades in
  // quickly and back out slowly, so the film does not pump up and down.
  const call = useCall()
  const level = call.status === 'joined' ? call.duckLevel : 'off'
  const factor = level === 'off' ? 1 : call.ducking ? DUCK[level].talking : DUCK[level].call
  // Both players are ducked (each from its own volume): which one is active
  // can change between YouTube and an uploaded file during the call.
  const baseVolumeRef = useRef(new Map<YTPlayer, number>())
  const appliedRef = useRef(1)
  useEffect(() => {
    const players = [ytReady ? ytRef.current : null, fileReady ? fileRef.current : null].filter((p): p is YTPlayer => !!p)
    for (const p of players) if (!baseVolumeRef.current.has(p) && factor !== 1) baseVolumeRef.current.set(p, p.getVolume())
    const from = appliedRef.current
    const steps = factor < from ? 6 : 16 // ~150 ms down, ~400 ms back up
    let i = 0
    const id = setInterval(() => {
      i += 1
      const f = from + ((factor - from) * i) / steps
      appliedRef.current = f
      for (const p of players) {
        const base = baseVolumeRef.current.get(p)
        if (base != null) p.setVolume(Math.round(base * f))
      }
      if (i >= steps) {
        clearInterval(id)
        if (factor === 1) baseVolumeRef.current.clear()
      }
    }, 25)
    return () => clearInterval(id)
  }, [ytReady, fileReady, factor])

  // Follow every authoritative change.
  useEffect(() => {
    if (ready) apply()
  }, [ready, playback, apply])

  // Periodic drift correction and seek detection.
  useEffect(() => {
    if (!ready) return
    const id = setInterval(() => {
      const p = playerRef.current
      const pb = playbackRef.current
      if (!p || !pb?.item || pb.status === 'idle' || loadedItemRef.current !== pb.item.id) return
      const state = p.getPlayerState()
      const now = Date.now()
      const time = p.getCurrentTime()
      const prev = sampleRef.current
      sampleRef.current = { time, at: now, playing: state === YTState.PLAYING }
      if (now < suppressUntilRef.current) return
      if (state !== YTState.PLAYING && state !== YTState.PAUSED) return

      const userJumped = !!prev && iframeFocused() && detectJump(prev.time, prev.at, time, now, prev.playing)
      const decision = decideCorrection({
        playback: pb,
        serverNow: ctrl.clock.now(),
        localTime: time,
        userJumped,
        canControl: canControlRef.current,
        msSinceLastCorrection: now - lastCorrectionRef.current,
      })
      if (decision.kind === 'user_seek') {
        ctrl.control('seek', decision.to)
        suppress(900)
        lastCorrectionRef.current = now
      } else if (decision.kind === 'seek') {
        if (userJumped && !canControlRef.current) toast(translate('Only the host can control playback in this room'))
        p.seekTo(decision.to, true)
        suppress(900)
        lastCorrectionRef.current = now
      }
    }, POLL_MS)
    return () => clearInterval(id)
  }, [ready, ctrl, toast])

  const startManually = () => {
    const p = playerRef.current
    if (!p) return
    setBlocked(p.isMuted() ? 'muted' : 'none')
    apply()
    p.playVideo()
  }

  const unmute = () => {
    playerRef.current?.unMute()
    setBlocked('none')
  }

  const idle = !playback?.item || playback.status === 'idle'
  // Phones keep the screen on while the room is playing.
  useWakeLock(playback?.status === 'playing')

  return (
    <section
      aria-label={t('Video player')}
      className={cx('flex flex-col', fill && 'min-h-0 flex-1', !fill && (idle ? 'bg-brand-soft' : 'bg-black'))}
    >
      <div
        className={cx('relative mx-auto w-full overflow-hidden bg-black', fill ? 'min-h-0 flex-1' : cx('aspect-video', videoClassName))}
        style={fill ? undefined : videoStyle}
      >
        <div ref={hostRef} className={cx('absolute inset-0 [&>iframe]:size-full', (idle || isFile) && 'invisible')} />
        <video
          ref={videoRef}
          controls
          playsInline
          preload="auto"
          aria-label={playback?.item?.title}
          className={cx('absolute inset-0 size-full bg-black', (idle || !isFile) && 'invisible')}
        >
          {/* Each viewer picks a language (or none) with the player's CC button. */}
          {isFile && playback?.item && <SubtitleTracks item={playback.item} />}
        </video>
        {idle && <EmptyStage canAdd />}
        <ReactionOverlay />
        <CountdownOverlay />
        {playback?.waiting && (
          <p
            role="status"
            className="pointer-events-none absolute top-3 left-1/2 inline-flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-2xl bg-black/75 px-4 py-2 text-small font-semibold text-white"
          >
            <CloudUpload className="size-4 shrink-0 animate-pulse" aria-hidden="true" />
            {t('Waiting for the upload to catch up. It goes on by itself.')}
          </p>
        )}
        {overlay}
        {loadError && !isFile && (
          <div className="absolute inset-0 grid place-items-center bg-panel p-6 text-center text-room-ink">
            <p className="max-w-sm">{loadError}</p>
          </div>
        )}
      </div>
      {blocked !== 'none' && !idle && (
        <div className="flex flex-wrap items-center gap-3 bg-brand px-4 py-2.5 text-white" role="status">
          <span className="flex-1 text-[0.9375rem]">
            {blocked === 'muted'
              ? t('Playing without sound because your browser blocked autoplay.')
              : t('Your browser is waiting for a click before it plays video.')}
          </span>
          {blocked === 'muted' ? (
            <Button size="sm" tone="dark" variant="ink" icon={<Volume2 className="size-4" />} onClick={unmute}>
              {t('Turn sound on')}
            </Button>
          ) : (
            <Button size="sm" tone="dark" variant="ink" icon={<Play className="size-4" />} onClick={startManually}>
              {t('Start watching')}
            </Button>
          )}
        </div>
      )}
      {videoError && !idle && (
        <div className="flex flex-wrap items-center gap-3 bg-danger-soft px-4 py-2.5 font-medium text-danger-ink" role="alert">
          <span className="flex-1 text-[0.9375rem]">{videoError}</span>
          {canControl ? (
            <Button size="sm" tone="dark" variant="secondary" icon={<SkipForward className="size-4" />} onClick={() => ctrl.queueSkip()}>
              {t('Skip video')}
            </Button>
          ) : (
            <SkipVoteButton />
          )}
        </div>
      )}
      {!cinema && (
        <PlaybackBar
          playback={playback}
          duration={playback?.duration ?? localDuration}
          onResync={apply}
          theater={theater}
          onToggleTheater={onToggleTheater}
          cinemaButton={onToggleCinema ? <CinemaButton on={cinema} onToggle={onToggleCinema} /> : null}
          call={callControls}
          booster={isFile && !idle ? <BoostButton player={fileRef} /> : null}
        />
      )}
    </section>
  )
}

const LANG_NAMES: Record<string, string> = {
  id: 'Bahasa Indonesia',
  en: 'English',
  zh: '中文',
  ms: 'Bahasa Melayu',
  ja: '日本語',
  ko: '한국어',
}

/** One <track> per subtitle file; the first matching the viewer's language is on. */
function SubtitleTracks({ item }: { item: QueueItem }) {
  const t = useT()
  const { lang } = useI18n()
  const tracks: SubtitleTrack[] = item.subtitle_tracks?.length
    ? item.subtitle_tracks
    : item.subtitle_url
      ? [{ url: item.subtitle_url }]
      : []
  const preferred = Math.max(
    0,
    tracks.findIndex((tr) => tr.lang === lang),
  )
  return (
    <>
      {tracks.map((tr, i) => (
        <track
          key={tr.url}
          kind="subtitles"
          src={tr.url}
          srcLang={tr.lang ?? 'und'}
          label={(tr.lang && LANG_NAMES[tr.lang]) ?? (tracks.length > 1 ? t('Subtitles {n}', { n: i + 1 }) : t('Subtitles'))}
          default={i === preferred}
        />
      ))}
    </>
  )
}

/** Video volume (share of the viewer's own setting) in a call, and while friends talk. */
const DUCK = {
  light: { call: 0.9, talking: 0.6 },
  strong: { call: 0.7, talking: 0.3 },
} as const

/** Item source for the player: YouTube id, or the uploaded file's address. */
const source = (item: { video_id: string; media_url?: string }) => item.media_url ?? item.video_id

const BOOST_STEPS = [1, 1.5, 2, 3]
const BOOST_KEY = 'partello.boost'

function savedBoost(): number {
  try {
    const n = Number(localStorage.getItem(BOOST_KEY))
    return BOOST_STEPS.includes(n) ? n : 1
  } catch {
    return 1
  }
}

/**
 * Makes quiet uploads louder than the browser's 100% (YouTube's iframe keeps
 * its sound to itself, so this is for uploaded files only). Each press steps
 * through 100–300%; the choice is remembered on this device.
 */
function BoostButton({ player }: { player: { current: FilePlayer | null } }) {
  const t = useT()
  const [boost, setBoost] = useState(() => player.current?.boost ?? 1)

  const step = () => {
    // The first press goes straight to the level chosen last time.
    const saved = boost === 1 ? savedBoost() : 1
    const next = saved > 1 ? saved : (BOOST_STEPS[(BOOST_STEPS.indexOf(boost) + 1) % BOOST_STEPS.length] ?? 1)
    player.current?.setBoost(next)
    setBoost(next)
    try {
      localStorage.setItem(BOOST_KEY, String(next))
    } catch {
      // Not remembered; the boost still works for this visit.
    }
  }

  const label = boost > 1 ? t('Volume boost {pct}%: press to change', { pct: boost * 100 }) : t('Boost the volume past 100%')
  return (
    <button
      type="button"
      onClick={step}
      aria-label={label}
      title={label}
      className={cx(
        'tabular inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-3 text-small font-semibold transition-colors',
        boost > 1 ? 'bg-brand text-white hover:bg-brand' : 'bg-raised text-room-ink hover:bg-room-line',
      )}
    >
      <Volume2 className="size-[18px]" aria-hidden="true" />
      {boost > 1 ? `${boost * 100}%` : '+'}
    </button>
  )
}

function EmptyStage({ canAdd }: { canAdd: boolean }) {
  const t = useT()
  const uploads = useRoom((s) => !!s.limits?.uploads)
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-brand-soft p-6 text-center text-room-ink sm:p-10">
      <CouchFriends className="w-[clamp(8rem,22%,15rem)]" />
      <p className="display mt-3 text-[clamp(1.375rem,3vw,2.25rem)]">{t('Nothing on screen yet')}</p>
      {canAdd && (
        <p className="max-w-md text-room-muted">
          {uploads
            ? t('Paste a YouTube link in the queue, or upload your own video, and it starts playing for everyone.')
            : t('Paste a YouTube link in the queue and it starts playing for everyone.')}
        </p>
      )}
    </div>
  )
}

/**
 * Partello's own controls, outside the YouTube frame: one bar for the video,
 * the call and reactions. Shows room time, not local time.
 */
function PlaybackBar({
  playback,
  duration,
  onResync,
  theater,
  onToggleTheater,
  cinemaButton,
  booster,
  call,
}: {
  playback: Playback | null
  duration: number | null
  onResync: () => void
  theater: boolean
  onToggleTheater?: () => void
  cinemaButton?: ReactNode
  booster?: ReactNode
  call?: ReactNode
}) {
  const t = useT()
  const ctrl = useController()
  const canControl = useCanControl()
  const [now, setNow] = useState(() => ctrl.clock.now())
  const [scrub, setScrub] = useState<number | null>(null)

  useEffect(() => {
    if (playback?.status !== 'playing') return
    const id = setInterval(() => setNow(ctrl.clock.now()), 250)
    return () => clearInterval(id)
  }, [playback?.status, ctrl])

  const hasItem = !!playback?.item && playback.status !== 'idle'
  const position = hasItem ? expectedPosition(playback, playback.status === 'playing' ? now : playback.updated_at) : 0
  const shown = scrub ?? position
  const max = duration && duration > 0 ? duration : Math.max(position, 1)
  const playing = playback?.status === 'playing'

  const toggle = () => {
    if (!playback) return
    ctrl.control(playing ? 'pause' : 'play', expectedPosition(playback, ctrl.clock.now()))
  }

  const commitScrub = () => {
    if (scrub != null) ctrl.control('seek', scrub)
    setScrub(null)
  }

  return (
    <div className="flex flex-col gap-1.5 bg-panel px-3 py-2">
      <div className="flex items-center gap-3">
        <span className="tabular shrink-0 text-small text-room-muted">{formatTime(shown)}</span>
        <input
          type="range"
          aria-label={t('Seek')}
          min={0}
          max={max}
          step={0.5}
          value={Math.min(shown, max)}
          disabled={!hasItem || !canControl || !duration}
          onChange={(e) => setScrub(Number(e.target.value))}
          onPointerUp={commitScrub}
          onKeyUp={commitScrub}
          onBlur={() => setScrub(null)}
          className="h-2 min-w-0 flex-1 cursor-pointer accent-brand disabled:cursor-default disabled:opacity-40"
        />
        <span className="tabular shrink-0 text-small text-room-muted">{duration ? formatTime(duration) : '–:––'}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {canControl ? (
          <IconButton
            size="sm"
            label={playing ? t('Pause for everyone') : t('Play for everyone')}
            disabled={!hasItem}
            onClick={toggle}
          >
            {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
          </IconButton>
        ) : (
          <AskHostButton playing={playing} disabled={!hasItem || !!playback?.waiting} />
        )}
        {canControl ? (
          <IconButton size="sm" label={t('Skip to next video')} disabled={!hasItem} onClick={() => ctrl.queueSkip()}>
            <SkipForward className="size-[18px]" />
          </IconButton>
        ) : (
          <SkipVoteButton />
        )}
        {canControl && (
          <IconButton
            size="sm"
            label={t('Start together: count down 3-2-1 for everyone')}
            disabled={!hasItem}
            onClick={() => ctrl.startCountdown()}
          >
            <Timer className="size-[18px]" />
          </IconButton>
        )}
        <IconButton size="sm" label={t('Re-sync with the room')} onClick={onResync} disabled={!hasItem}>
          <RefreshCw className="size-[18px]" />
        </IconButton>
        {booster}
        {!canControl && (
          <span
            className="hidden items-center gap-1.5 px-1 text-small text-room-muted xl:inline-flex"
            title={t('The host controls playback')}
          >
            <Lock className="size-3.5" aria-hidden="true" /> {t('Host controls playback')}
          </span>
        )}
        {/* On phones the call gets its own row below. */}
        {call && <div className="order-last flex basis-full justify-center sm:order-none sm:ml-auto sm:basis-auto">{call}</div>}
        <div className={cx('ml-auto flex items-center gap-1.5', !!call && 'sm:ml-0')}>
          <ReactionPicker />
          {cinemaButton}
          {onToggleTheater && (
            <IconButton size="sm" label={theater ? t('Exit theater mode') : t('Theater mode: full screen with chat')} onClick={onToggleTheater}>
              {theater ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
            </IconButton>
          )}
        </div>
      </div>
    </div>
  )
}
