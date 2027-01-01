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
import { CloudOff, CloudUpload, Lock, Maximize, Mic, MicOff, Minimize, MonitorPlay, Pause, Phone, Play, Popcorn, RefreshCw, SkipForward, Timer, Volume2 } from 'lucide-react'
import type { Playback, QueueItem, SubtitleTrack, UploadView } from '../../realtime/protocol'
import { useCanControl, useController, useRoom, useSelf } from '../../room/context'
import { useToast } from '../../components/Toast'
import { useCall } from '../call/CallProvider'
import { translate, useI18n, useT } from '../../i18n'
import { Button, IconButton, Spinner } from '../../components/Button'
import { CouchFriends } from '../../components/Doodles'
import { cx, formatTime } from '../../lib/format'
import { useMedia } from '../../lib/viewport'
import {
  CATCH_UP_FROM,
  DRIFT_TOLERANCE,
  FAR,
  Follower,
  LIVE_COOLDOWN_MS,
  LIVE_EDGE,
  USER_SEEK_THRESHOLD,
  decideCorrection,
  detectJump,
  expectedPosition,
  isHeld,
  fellBehindLive,
  playerErrorMessage,
} from './syncMath'
import { isIos } from '../../lib/pwa'
import { YTState, loadYouTubeApi, type YTPlayer } from './youtubeApi'
import { FilePlayer } from './filePlayer'
import { useLeak } from '../call/leak'
import { ReactionOverlay, ReactionPicker } from '../reactions/Reactions'
import { SkipVoteButton } from './SkipVote'
import { AskHostButton, askLabel, useAskHost, useHostAsks } from './AskHost'
import { CountdownOverlay } from './Countdown'
import { useWakeLock } from './useWakeLock'
import { canFloat, float, floatOnLeave, isFloating, setHandler } from './pictureInPicture'
import { FilmVolumeButton, FilmVolumeNote, FilmVolumePanel, useFilmVolume, type FilmVolumeState } from './FilmVolume'
import { MoreMenu, type MenuAction } from './MoreMenu'
import { SubtitleShift } from './SubtitleShift'
import { followShift } from './subtitles'
import { CinemaButton } from '../theater/CinemaOverlay'

const POLL_MS = 500
/** How far the room may be from its one speaker (seconds). */
const LEAD_TOLERANCE = 0.3
/** While the one speaker loads, the room is told to wait this often. */
const HOLD_MS = 1500
/** A player that stays paused (or running) against the room this long was told to from outside. */
const DIFFERS_MS = 1500
/** A song that can't play here makes room for the next after this long. */
const SKIP_BROKEN_MS = 5000
/** How long after leaving the player a jump made in it may still show. */
const JUMP_LOAD_MS = 8000
/** A song that stands still this long is stuck, not just loading. */
const HELD_MS = 6000
/** Someone just pressed a button here: the leading player waits for the room's answer. */
const ANSWER_MS = 1200
/** A jump the player has not made by then is asked for once more. */
const GOAL_MS = 4000
/** The hint about the small window comes once per visit. */
let tipShown = false
let backTold = false
/** Away for less than this, nothing is worth going back for. */
const AWAY_MS = 3000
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
  /** Part of the music screen, which has its own controls and empty state. */
  music?: boolean
  /** The picture is not shown, only heard; notices still are. */
  unseen?: boolean
  /**
   * The one speaker of a jam session: the room's clock follows this player. A
   * song must never speed up or jump to catch up with the clock.
   */
  lead?: boolean
  /** Moves on by itself when a song can't play here. */
  skipBroken?: boolean
  /** Where the song is on this device, twice a second; `running` is false while it still loads. */
  onHeard?: (seconds: number, playback: Playback, running: boolean) => void
  /** Unseen and stuck, often behind an ad: someone wants to look. */
  onLook?: () => void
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
  music = false,
  unseen = false,
  lead = false,
  skipBroken = false,
  onHeard,
  onLook,
}: TheaterProps = {}) {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const playback = useRoom((s) => s.playback)
  const canControl = useCanControl()

  const hostRef = useRef<HTMLDivElement>(null)
  /** The room plays, but this player's time stands still. */
  const [held, setHeld] = useState(false)
  /** Someone pressed start: if it still doesn't play, it wasn't only the browser. */
  const [tried, setTried] = useState(false)
  const movedRef = useRef<{ item: string; time: number; at: number } | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const ytRef = useRef<YTPlayer | null>(null)
  const fileRef = useRef<FilePlayer | null>(null)
  /** Whichever of the two players shows the current item. */
  const playerRef = useRef<YTPlayer | null>(null)
  const touch = useMedia('(hover: none) and (pointer: coarse)')
  const [ytReady, setYtReady] = useState(false)
  const [fileReady, setFileReady] = useState(false)
  const isFile = !!playback?.item?.media_url
  const ready = isFile ? fileReady : ytReady
  const [loadError, setLoadError] = useState<string | null>(null)
  const [videoError, setVideoError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked>('none')
  /** Cinema mode on a touch screen: a tap brings our bar back for a moment. */
  const [peek, setPeek] = useState(0)
  const [buffering, setBuffering] = useState(false)
  const [localDuration, setLocalDuration] = useState<number | null>(null)

  // Latest values for imperative callbacks.
  const playbackRef = useRef<Playback | null>(playback)
  const canControlRef = useRef(canControl)
  const loadedItemRef = useRef<string | null>(null)
  const leadRef = useRef(lead)
  /** The last room state this player was moved to. */
  const followedRef = useRef(-1)
  /** Where the leading player last told the room to be, until the room answers. */
  const toldRef = useRef<number | null>(null)
  /** Where the player is loading to, until it runs: its own time may still say 0. */
  const goalRef = useRef<number | null>(null)
  const goalSinceRef = useRef(0)
  /** Since when the leading player does the opposite of the room (0: it doesn't). */
  const differsRef = useRef(0)
  const lengthTriedRef = useRef(0)
  const suppressUntilRef = useRef(0)
  const lastCorrectionRef = useRef(0)
  const durationReportedRef = useRef<string | null>(null)
  /** Where a live stream's player settled after going to the live moment. */
  const liveAnchorRef = useRef<{ time: number; at: number } | null>(null)
  const wentLiveRef = useRef(0)
  const sampleRef = useRef<{ time: number; at: number; playing: boolean } | null>(null)
  /** Whether the last look at the player found it running. */
  const wasPlayingRef = useRef(false)
  /** When the player last had the focus: a jump may load after the person moved on. */
  const focusedAtRef = useRef(0)
  /** The speed set to catch up with the room (1: normal), and when it last changed. */
  const rateRef = useRef({ rate: 1, at: 0 })
  /** Keeps this player in step when the room, not this device, sets the pace. */
  const [follower] = useState(() => new Follower(isIos()))
  /** Paused because the room's speaker is stuck. */
  const waitsRef = useRef(false)
  /** Since when a jump of ours is loading; the room is told again once the picture runs. */
  const settlingRef = useRef(0)
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const blockedRef = useRef<Blocked>('none')
  const touchRef = useRef(touch)
  useEffect(() => {
    touchRef.current = touch
  }, [touch])

  useEffect(() => {
    playbackRef.current = playback
  }, [playback])
  useEffect(() => {
    canControlRef.current = canControl
  }, [canControl])
  useEffect(() => {
    leadRef.current = lead && canControl
  }, [lead, canControl])
  useEffect(() => {
    blockedRef.current = blocked
  }, [blocked])

  const suppress = (ms: number) => {
    suppressUntilRef.current = Date.now() + ms
    sampleRef.current = null
    wasPlayingRef.current = false
  }

  const iframeFocused = () => {
    const p = playerRef.current
    if (!p) return false
    return p instanceof FilePlayer ? p.hasUserFocus() : document.activeElement === p.getIframe()
  }

  /** Is the current item a live stream? Known once the player has loaded it. */
  const checkLive = useCallback((): boolean => {
    const item = playbackRef.current?.item
    if (!item || item.media_url) return false
    if (ctrl.store.getState().liveItem === item.id) return true
    const data = ytRef.current?.getVideoData?.()
    if (!data?.isLive || data.video_id !== item.video_id) return false
    ctrl.store.dispatch({ type: 'live', itemId: item.id })
    return true
  }, [ctrl])

  const goLive = useCallback(() => {
    const p = playerRef.current
    if (!p) return
    suppress(2500)
    wentLiveRef.current = Date.now()
    liveAnchorRef.current = null
    p.seekTo(LIVE_EDGE, true)
  }, [])

  const reportDuration = useCallback(() => {
    const p = playerRef.current
    const item = playbackRef.current?.item
    if (!p || !item || checkLive()) return
    const d = p.getDuration()
    if (d > 0) {
      setLocalDuration(d)
      if (durationReportedRef.current !== item.id) {
        durationReportedRef.current = item.id
        ctrl.reportDuration(item.id, d)
      }
    }
  }, [ctrl, checkLive])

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

  const setRate = (p: YTPlayer, rate: number) => {
    if (rateRef.current.rate === rate) return
    rateRef.current = { rate, at: Date.now() }
    p.setPlaybackRate(rate)
  }

  /** Our own jump. Without a sample from before, it is never taken for the user's. */
  const moveTo = useCallback(
    (p: YTPlayer, seconds: number) => {
      follower.moved(Date.now())
      goalRef.current = seconds
      goalSinceRef.current = Date.now()
      p.seekTo(seconds, true)
      sampleRef.current = null
    },
    [follower],
  )

  /** The room now follows this player: a next jump is measured from here. */
  const anchor = useCallback((time: number, playing: boolean) => {
    suppress(900)
    sampleRef.current = { time, at: Date.now(), playing }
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
    setRate(p, 1)
    if (!pb.item || pb.status === 'idle') {
      if (loadedItemRef.current) {
        p.pauseVideo()
        loadedItemRef.current = null
      }
      return
    }
    // The leading player is the one that holds the room: for itself the clock runs.
    const target = expectedPosition(leadRef.current ? { ...pb, holds: false } : pb, ctrl.clock.now())
    // The room told us nothing new: the leading player stays where it is.
    const inCharge = leadRef.current && pb.version === followedRef.current
    const news = pb.version !== followedRef.current
    followedRef.current = pb.version
    const told = toldRef.current
    if (news) toldRef.current = null
    // The room repeats what the leading player just said.
    if (news && leadRef.current && told != null && pb.status === 'playing' && Math.abs(pb.position - told) < 0.1 && pb.item.id === loadedItemRef.current) return

    if (pb.item.id !== loadedItemRef.current) {
      loadedItemRef.current = pb.item.id
      setVideoError(null)
      setLocalDuration(null)
      liveAnchorRef.current = null
      wentLiveRef.current = 0
      suppress(2000)
      goalRef.current = target
      goalSinceRef.current = Date.now()
      follower.moved(Date.now())
      if (pb.status === 'playing') {
        p.loadVideoById({ videoId: source(pb.item), startSeconds: target })
        checkAutoplay()
      } else {
        p.cueVideoById({ videoId: source(pb.item), startSeconds: target })
      }
      return
    }

    const state = p.getPlayerState()
    if (checkLive()) {
      const running = state === YTState.PLAYING || state === YTState.BUFFERING
      suppress(900)
      if (pb.status !== 'playing') {
        if (running) p.pauseVideo()
      } else if (!running) {
        // The stream went on during the pause.
        goLive()
        p.playVideo()
        checkAutoplay()
      }
      return
    }
    if (state === YTState.ENDED && pb.status === 'playing' && p.getDuration() > 0 && target >= p.getDuration() - 3) {
      // It ended while the connection was down: say so again, don't start over.
      ctrl.reportEnded(pb.item.id)
      return
    }
    const current = p.getCurrentTime()
    waitsRef.current = !leadRef.current && isHeld(pb, ctrl.clock.now())
    if (waitsRef.current) {
      // Wait at the spot where the speaker will go on.
      suppress(900)
      p.pauseVideo()
      if (Math.abs(current - pb.position) > 0.3) moveTo(p, pb.position)
      return
    }
    const last = sampleRef.current
    if (last && pb.status === 'playing' && canControlRef.current && Date.now() - focusedAtRef.current < JUMP_LOAD_MS) {
      // Jumped again before the room answered the first jump: the newest one
      // counts, and the next look at the player shares it.
      if (detectJump(last.time, last.at, current, Date.now(), last.playing)) return
    }
    anchor(current, pb.status === 'playing')
    if (pb.status === 'playing') {
      // While our own jump loads, the room's clock runs ahead of us on purpose.
      const gap = Math.abs(current - target)
      // A small gap can wait if this player has only just jumped (the poll below sees to it).
      const due = gap > FAR || follower.rested(Date.now())
      if (!inCharge && due && gap > (settlingRef.current ? USER_SEEK_THRESHOLD : DRIFT_TOLERANCE)) moveTo(p, leadRef.current ? target : target + follower.lag)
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
          moveTo(p, target)
        }
      }
    }
    lastCorrectionRef.current = Date.now()
  }, [ctrl, checkAutoplay, checkLive, goLive, anchor, follower, moveTo])

  const resync = () => {
    apply()
    if (playbackRef.current?.status === 'playing' && checkLive()) goLive()
  }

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
      const own = rateRef.current
      if (rate !== 1 && rate !== own.rate && Date.now() - own.at > 2000) {
        p.setPlaybackRate(1)
        rateRef.current = { rate: 1, at: 0 }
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
            settlingRef.current = Date.now()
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
      if (Date.now() < suppressUntilRef.current) return
      const focused = iframeFocused()
      if (touchRef.current || !focused) {
        // Phones do not always say that the player was tapped. A film that was
        // running and stops (or starts in a paused room) while the page stays in
        // view was the person. Switching apps pauses too, even with the player
        // still focused from an earlier tap, but it hides the page.
        const wasPlaying = wasPlayingRef.current
        if (!touchRef.current || (!focused && state === YTState.PAUSED && !wasPlaying)) return
        clearTimeout(tapTimerRef.current)
        tapTimerRef.current = setTimeout(() => {
          const still = playerRef.current === p && p.getPlayerState() === state && Date.now() >= suppressUntilRef.current
          if (still && document.visibilityState === 'visible') userToggled(state)
        }, 400)
        return
      }
      userToggled(state)
    }

    function userToggled(state: number) {
      const p = playerRef.current
      const pb = playbackRef.current
      if (!p || !pb?.item) return
      // The user clicked play/pause on the YouTube controls.
      const wantsPlay = state === YTState.PLAYING && pb.status !== 'playing'
      const wantsPause = state === YTState.PAUSED && pb.status === 'playing'
      if (!wantsPlay && !wantsPause) return
      if (canControlRef.current) {
        ctrl.control(wantsPlay ? 'play' : 'pause', checkLive() ? 0 : p.getCurrentTime())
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
      clearTimeout(tapTimerRef.current)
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

  // The host's volume for the film, and how far it gives way while friends talk
  // (nothing, unless the host picked it). A change fades in quickly and back out
  // slowly, so the film does not pump up and down. Songs have no film volume.
  const call = useCall()
  const film = useFilmVolume()
  const level = call.status === 'joined' ? call.duckLevel : 'off'
  const share = (music ? 1 : film.volume / 100) * (level === 'off' ? 1 : call.ducking ? DUCK[level].talking : DUCK[level].call)
  // Both players follow: which one is active can change between YouTube and an
  // uploaded file. `own` is what the viewer chose on the player itself.
  const volumesRef = useRef(new Map<YTPlayer, { own: number; set: number; at: number }>())
  const shareRef = useRef(share)
  useEffect(() => {
    const from = shareRef.current
    const volumes = volumesRef.current
    const players = [ytReady ? ytRef.current : null, fileReady ? fileRef.current : null].filter((p): p is YTPlayer => !!p)
    const put = (f: number) => {
      shareRef.current = f
      for (const p of players) {
        const v = volumes.get(p)!
        v.set = Math.round(v.own * f)
        v.at = performance.now()
        p.setVolume(v.set)
      }
    }
    for (const p of players) {
      const now = p.getVolume()
      const v = volumes.get(p)
      if (!v) volumes.set(p, { own: now, set: now, at: 0 })
      // YouTube reports a new volume a moment later, so only an old difference
      // is the viewer's own doing.
      else if (performance.now() - v.at > 1000 && Math.abs(now - v.set) > 1) v.own = Math.min(100, from > 0 ? now / from : now)
    }
    if (from === share) {
      // A player that just got ready. At full volume there is nothing to set.
      if (share !== 1) put(share)
      return
    }
    const steps = share < from ? 6 : 16 // ~150 ms down, ~400 ms back up
    let i = 0
    const id = setInterval(() => {
      i += 1
      put(i >= steps ? share : from + ((share - from) * i) / steps)
      if (i >= steps) clearInterval(id)
    }, 25)
    return () => clearInterval(id)
  }, [ytReady, fileReady, share])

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
      wasPlayingRef.current = state === YTState.PLAYING
      if (!leadRef.current && isHeld(pb, ctrl.clock.now())) {
        waitsRef.current = true
        movedRef.current = null
        setHeld(false)
        onHeard?.(time, pb, false)
        if (state === YTState.PLAYING) {
          suppress(900)
          p.pauseVideo()
        }
        return
      }
      if (waitsRef.current) {
        // No word from the speaker any more: go on with the room's clock.
        waitsRef.current = false
        apply()
        return
      }
      const moved = movedRef.current
      const over = !!pb.duration && time >= pb.duration - 2
      if (pb.status !== 'playing' || over || moved?.item !== pb.item.id || Math.abs(moved.time - time) > 1) {
        movedRef.current = { item: pb.item.id, time, at: now }
        setHeld(false)
      } else if (now - moved.at > HELD_MS) setHeld(true)
      if (pb.status === 'playing' && state !== YTState.ENDED) {
        const goal = goalRef.current
        // While a jump loads, the player may still tell the old time. Once it
        // runs from the new place, that is over, or it would look stuck for good.
        const since = now - goalSinceRef.current
        const there = goal === null || (time > goal - 2 && time < goal + since / 1000 + 2)
        if (state === YTState.PLAYING && (there || since >= 2 * GOAL_MS)) goalRef.current = null
        onHeard?.(there ? time : goal, pb, state === YTState.PLAYING && there)
      }
      if (iframeFocused()) focusedAtRef.current = now
      const touchedPlayer = now - focusedAtRef.current < JUMP_LOAD_MS
      if (now < suppressUntilRef.current) return
      if (state === YTState.BUFFERING && pb.status === 'playing' && canControlRef.current && touchedPlayer && !checkLive()) {
        // A jump that is still loading: tell the room now, so everyone loads together.
        const prev = sampleRef.current
        if (prev && detectJump(prev.time, prev.at, time, now, prev.playing)) {
          ctrl.control('seek', time)
          sampleRef.current = { time, at: now, playing: true }
          settlingRef.current = now
          lastCorrectionRef.current = now
        }
      }
      if (leadRef.current && pb.status === 'playing' && state !== YTState.PLAYING && state !== YTState.ENDED && !checkLive()) {
        const away = touchRef.current && document.visibilityState !== 'visible'
        if (state === YTState.PAUSED && goalRef.current === null && blockedRef.current !== 'needs_click' && !away) {
          // Paused with a media key or by the system: that is for the room too.
          differsRef.current ||= now
          if (now - differsRef.current >= DIFFERS_MS) {
            differsRef.current = 0
            ctrl.control('pause', time, pb.item.id)
          }
          return
        }
        // No sound yet: the room and its lyrics wait instead of running ahead.
        const at = Math.max(time, goalRef.current ?? 0)
        if (expectedPosition({ ...pb, holds: false }, ctrl.clock.now()) - at > 1 && now - lastCorrectionRef.current > HOLD_MS && now - ctrl.controlledAt > ANSWER_MS) {
          toldRef.current = at
          ctrl.control('seek', at, pb.item.id)
          lastCorrectionRef.current = now
        }
        return
      }
      if (state !== YTState.PLAYING && state !== YTState.PAUSED) return
      if (pb.duration == null && state === YTState.PLAYING && (music || canControlRef.current) && now - lengthTriedRef.current > 5000) {
        // Not told yet, or the message got lost.
        lengthTriedRef.current = now
        durationReportedRef.current = null
        reportDuration()
      }
      // Not sampled while it loads or while we move it: a jump shows as soon as
      // the picture runs again, and our own seeks never look like the user's.
      const prev = sampleRef.current
      sampleRef.current = { time, at: now, playing: state === YTState.PLAYING }

      if (checkLive()) {
        if (state !== YTState.PLAYING || pb.status !== 'playing') return
        if (!wentLiveRef.current) return goLive()
        const jumped = !!prev && touchedPlayer && detectJump(prev.time, prev.at, time, now, prev.playing)
        liveAnchorRef.current ??= { time, at: now }
        if (now - wentLiveRef.current < LIVE_COOLDOWN_MS) return
        if (!fellBehindLive(liveAnchorRef.current, time, now)) return
        if (jumped) toast(translate('This is a live stream, so everyone stays at the live moment'))
        goLive()
        return
      }

      const behind = expectedPosition(leadRef.current ? { ...pb, holds: false } : pb, ctrl.clock.now()) - time
      if (leadRef.current && pb.status === 'playing') {
        const goal = goalRef.current
        if (goal !== null && Math.abs(time - goal) > USER_SEEK_THRESHOLD && now - goalSinceRef.current < 2 * GOAL_MS) {
          // Still at the old place although it says it plays: the room must not go back there.
          if (now - goalSinceRef.current >= GOAL_MS && now - lastCorrectionRef.current >= GOAL_MS) {
            lastCorrectionRef.current = now
            p.seekTo(goal, true)
          }
          return
        }
        // Loaded, or a jump in the player: the room (and its lyrics) goes on from here.
        settlingRef.current = 0
        goalRef.current = null
        differsRef.current = 0
        if (Math.abs(behind) > LEAD_TOLERANCE && now - lastCorrectionRef.current > 2000 && now - ctrl.controlledAt > ANSWER_MS) {
          toldRef.current = time
          ctrl.control('seek', time, pb.item.id)
          lastCorrectionRef.current = now
        }
        return
      }
      if (leadRef.current && pb.status === 'paused' && state === YTState.PLAYING) {
        // Started again with a media key.
        differsRef.current ||= now
        if (now - differsRef.current >= DIFFERS_MS) {
          differsRef.current = 0
          ctrl.control('play', time, pb.item.id)
        }
        return
      }
      differsRef.current = 0
      if (settlingRef.current) {
        // The picture runs again after our jump: everyone goes on from here.
        const waited = now - settlingRef.current
        settlingRef.current = 0
        const follows = state === YTState.PLAYING && pb.status === 'playing' && canControlRef.current
        if (follows && behind > CATCH_UP_FROM && behind < waited / 1000 + 1) {
          ctrl.control('seek', time)
          anchor(time, true)
          lastCorrectionRef.current = now
          return
        }
      }

      const userJumped = !!prev && touchedPlayer && detectJump(prev.time, prev.at, time, now, prev.playing)
      const decision = decideCorrection({
        playback: pb,
        serverNow: ctrl.clock.now(),
        localTime: time,
        userJumped,
        canControl: canControlRef.current,
        msSinceLastCorrection: now - lastCorrectionRef.current,
      })
      const running = state === YTState.PLAYING && pb.status === 'playing'
      if (decision.kind === 'user_seek') {
        ctrl.control('seek', decision.to)
        anchor(decision.to, state === YTState.PLAYING)
        lastCorrectionRef.current = now
      } else if (decision.kind === 'seek' && (userJumped || !running)) {
        if (userJumped && !canControlRef.current) toast(translate('Only the host can control playback in this room'))
        setRate(p, 1)
        moveTo(p, decision.to)
        suppress(900)
        lastCorrectionRef.current = now
      } else {
        // YouTube knows only steps of a quarter; a file can do it less noticeably.
        const next = running ? follower.next(behind, p instanceof FilePlayer ? 0.1 : 0.25, rateRef.current.rate, now) : { rate: 1 }
        if ('jump' in next) {
          setRate(p, 1)
          moveTo(p, expectedPosition(pb, ctrl.clock.now()) + next.jump)
          suppress(900)
          lastCorrectionRef.current = now
        } else setRate(p, next.rate)
      }
    }, POLL_MS)
    return () => clearInterval(id)
  }, [ready, ctrl, toast, checkLive, goLive, anchor, reportDuration, music, onHeard, follower, moveTo, apply])

  // Back from another app or a locked screen: catch up with the room at once.
  // Phones stop YouTube meanwhile, so someone alone goes on where it stopped.
  useEffect(() => {
    let left: { item: string; time: number; at: number } | null = null
    let timer: ReturnType<typeof setInterval> | undefined
    const alone = () => ctrl.store.getState().participants.length === 1
    const onChange = () => {
      // A pause just before the page went away was the phone, not the person.
      clearTimeout(tapTimerRef.current)
      clearInterval(timer)
      const p = playerRef.current
      const pb = playbackRef.current
      if (document.visibilityState !== 'visible') {
        const watched = touchRef.current && p && pb?.item && !pb.item.media_url && pb.status === 'playing' && canControlRef.current && !checkLive()
        const mine = watched && loadedItemRef.current === pb.item!.id && (leadRef.current || alone())
        left = mine ? { item: pb.item!.id, time: goalRef.current ?? p.getCurrentTime(), at: Date.now() } : null
        return
      }
      const was = left
      left = null
      const back = Date.now()
      const from = was && p ? Math.max(was.time, p.getCurrentTime()) : 0
      if (!was || pb?.item?.id !== was.item || back - was.at - (from - was.time) * 1000 < AWAY_MS) return apply()
      if (!backTold) {
        backTold = true
        toast(translate('Phones stop YouTube when you open another app. It goes on from where it stopped.'))
      }
      // The leading player moves the room by itself.
      if (leadRef.current) return apply()
      let sent = 0
      const rewind = () => {
        const now = playbackRef.current
        const ahead = now ? expectedPosition(now, ctrl.clock.now()) - from : 0
        const done = now?.item?.id !== was.item || now.status !== 'playing' || !alone() || ahead < (Date.now() - back) / 1000 + 2
        if (done || Date.now() - back > 15_000) {
          clearInterval(timer)
          apply()
        } else if (Date.now() - sent > 1500) {
          // Said again until the room agrees: the connection may have to come back first.
          sent = Date.now()
          ctrl.control('seek', from, was.item)
        }
      }
      timer = setInterval(rewind, 300)
      rewind()
    }
    document.addEventListener('visibilitychange', onChange)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onChange)
    }
  }, [apply, checkLive, ctrl, toast])

  // An uploaded film goes on in a small window over other apps, and the lock
  // screen gets its title and buttons.
  const title = isFile ? playback?.item?.title : undefined
  useEffect(() => {
    const video = videoRef.current
    if (!title || !video || !('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: 'Partello' })
    const press = (wish: 'play' | 'pause') => () => {
      const pb = playbackRef.current
      if (!pb?.item) return
      const matches = (pb.status === 'playing') === (wish === 'play')
      // The phone stopped only this player: join the room again.
      if (matches) return apply()
      if (canControlRef.current) ctrl.control(wish, video.currentTime)
      else if (wish === 'pause') video.pause()
    }
    setHandler('play', press('play'))
    setHandler('pause', press('pause'))
    const off = floatOnLeave(video)
    return () => {
      off()
      setHandler('play', null)
      setHandler('pause', null)
      navigator.mediaSession.metadata = null
    }
  }, [title, ctrl, apply])

  // Back from another app that stopped the film: tell once how to avoid it.
  useEffect(() => {
    const video = videoRef.current
    if (!touch || !isFile || !video) return
    let left = false
    const onChange = () => {
      if (document.visibilityState === 'hidden') {
        left = playbackRef.current?.status === 'playing' && !isFloating(video)
        return
      }
      if (!left || !canFloat(video) || tipShown) return
      tipShown = true
      toast(translate('The film can go on in a small window while you use other apps.'), 'info', {
        label: translate('Open small window'),
        onClick: () => void float(video),
      })
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [touch, isFile, toast])

  // Without the browser's controls nothing else shows that an upload is still
  // loading, or that the phone paused it by itself (a call, unplugged headphones).
  useEffect(() => {
    const video = videoRef.current
    if (!touch || !video) return
    let quiet = 0
    const id = setInterval(() => {
      const playing = playbackRef.current?.status === 'playing'
      setBuffering(isFile && playing && !video.paused && (video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA))
      const stopped = playing && !waitsRef.current && playerRef.current?.getPlayerState() === YTState.PAUSED
      quiet = stopped && document.visibilityState === 'visible' ? quiet + 1 : 0
      if (quiet === 6 && blockedRef.current === 'none') setBlocked('needs_click')
    }, 500)
    return () => {
      clearInterval(id)
      setBuffering(false)
    }
  }, [touch, isFile])

  useEffect(() => {
    if (!peek) return
    const id = setTimeout(() => setPeek(0), 5000)
    return () => clearTimeout(id)
  }, [peek])

  // Nobody stands next to the speaker to press "Skip".
  const errorItem = videoError ? playback?.item?.id : undefined
  useEffect(() => {
    if (!skipBroken || !errorItem || !canControl) return
    const id = setTimeout(() => {
      const p = playerRef.current
      // Without a picture the sound may still be fine.
      const heard = p instanceof FilePlayer ? !videoRef.current?.error : p?.getPlayerState() === YTState.PLAYING
      if (!heard && playbackRef.current?.status === 'playing') ctrl.reportEnded(errorItem)
    }, SKIP_BROKEN_MS)
    return () => clearTimeout(id)
  }, [skipBroken, errorItem, canControl, ctrl])

  const startManually = () => {
    const p = playerRef.current
    if (!p) return
    setBlocked(p.isMuted() ? 'muted' : 'none')
    setTried(true)
    apply()
    p.playVideo()
  }

  const unmute = () => {
    playerRef.current?.unMute()
    setBlocked('none')
  }

  const upload = useRoom((s) => {
    const item = s.playback?.item
    return item?.media_url ? s.uploads.find((u) => u.video_id === item.video_id) : undefined
  })
  const boost = useBoost(fileRef)
  useLeak(videoRef, call.localStream, call.status === 'joined' && isFile && playback?.status === 'playing', call.reportLeak)
  const subtitleShift = playback?.subtitle_shift ?? 0
  useEffect(() => {
    const v = videoRef.current
    return v && isFile ? followShift(v, subtitleShift) : undefined
  }, [isFile, subtitleShift])
  const idle = !playback?.item || playback.status === 'idle'
  const ended = !idle && !music && playback.status === 'ended'
  // Nothing left to watch: the friends come back instead of YouTube's last frame.
  const empty = idle || ended
  // Phones keep the screen on while the room is playing.
  useWakeLock(playback?.status === 'playing')

  return (
    <section
      aria-label={t('Video player')}
      className={cx('flex flex-col', fill && 'min-h-0 flex-1', !fill && (empty ? 'bg-brand-soft' : 'bg-black'))}
    >
      <div
        inert={unseen}
        className={cx(unseen && 'jam-picture', 'relative mx-auto w-full overflow-hidden bg-black', fill ? 'min-h-0 flex-1' : cx('aspect-video', videoClassName))}
        style={fill ? undefined : videoStyle}
      >
        <div ref={hostRef} className={cx('absolute inset-0 [&>iframe]:size-full', (empty || isFile) && 'invisible')} />
        <video
          ref={videoRef}
          // Touch screens have our bar right below; two sets of buttons only confuse.
          controls={!touch}
          onClick={() => touch && cinema && setPeek(Date.now())}
          playsInline
          preload="auto"
          aria-label={playback?.item?.title}
          className={cx('absolute inset-0 size-full bg-black', (empty || !isFile) && 'invisible')}
        >
          {/* Each viewer picks a language (or none) with the player's CC button. */}
          {isFile && playback?.item && <SubtitleTracks item={playback.item} />}
        </video>
        {buffering && !empty && !playback?.waiting && (
          <span role="status" aria-label={t('Loading the video')} className="pointer-events-none absolute inset-0 grid place-items-center text-white">
            <Spinner className="size-10" />
          </span>
        )}
        {empty && !music && <EmptyStage canAdd ended={ended} />}
        {!music && <ReactionOverlay />}
        <CountdownOverlay />
        {playback?.waiting && (
          <p
            role="status"
            className="pointer-events-none absolute top-3 left-1/2 inline-flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-2xl bg-black/75 px-4 py-2 text-small font-semibold text-white"
          >
            {upload?.stalled ? (
              <CloudOff className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <CloudUpload className="size-4 shrink-0 animate-pulse" aria-hidden="true" />
            )}
            {upload?.stalled
              ? t('The upload stopped. Ask {name} to upload it again.', { name: playback.item?.added_by_name ?? '' })
              : t('Waiting for the upload to catch up. It goes on by itself.')}
          </p>
        )}
        {overlay}
        {loadError && !isFile && (
          <div className="absolute inset-0 grid place-items-center bg-panel p-6 text-center text-room-ink">
            <p className="max-w-sm">{loadError}</p>
          </div>
        )}
      </div>
      {blocked !== 'none' && !empty && (
        <div className="flex flex-wrap items-center gap-3 bg-brand px-4 py-2.5 text-white" role="status">
          <span className="flex-1 text-[0.9375rem]">
            {blocked === 'muted'
              ? t('Playing without sound because your browser blocked autoplay.')
              : music
                ? t('Your browser is waiting for a click before it plays sound.')
                : t('Your browser is waiting for a click before it plays video.')}
          </span>
          {blocked === 'muted' ? (
            <Button size="sm" tone="dark" variant="ink" icon={<Volume2 className="size-4" />} onClick={unmute}>
              {t('Turn sound on')}
            </Button>
          ) : (
            <Button size="sm" tone="dark" variant="ink" icon={<Play className="size-4" />} onClick={startManually}>
              {music ? t('Start the music') : t('Start watching')}
            </Button>
          )}
        </div>
      )}
      {unseen && onLook && held && (tried || blocked !== 'needs_click') && !videoError && !idle && (
        <div role="status" className="pop-in ml-auto w-fit">
          {/* YouTube doesn't tell pages about its ads, so this can only guess. */}
          <Button size="sm" tone="dark" icon={<MonitorPlay className="size-4" />} onClick={onLook}>
            {t('Maybe an ad. Show the video')}
          </Button>
        </div>
      )}
      {videoError && !empty && (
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
      {!music && (!cinema || (touch && peek > 0)) && (
        <PlaybackBar
          playback={playback}
          duration={playback?.duration ?? localDuration}
          onResync={resync}
          theater={theater}
          onToggleTheater={onToggleTheater}
          cinemaButton={onToggleCinema ? <CinemaButton on={cinema} onToggle={onToggleCinema} /> : null}
          call={callControls}
          upload={upload}
          boost={isFile && !idle ? boost : null}
          film={film}
          onToggleCinema={onToggleCinema}
          touch={touch}
          video={isFile && !idle ? videoRef : null}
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
function useBoost(player: { current: FilePlayer | null }) {
  const [boost, setBoost] = useState(1)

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
  return { boost, step }
}

function BoostButton({ boost, step }: { boost: number; step: () => void }) {
  const t = useT()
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

function EmptyStage({ canAdd, ended }: { canAdd: boolean; ended: boolean }) {
  const t = useT()
  const uploads = useRoom((s) => !!s.limits?.uploads)
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-brand-soft p-6 text-center text-room-ink sm:p-10">
      <CouchFriends className="w-[clamp(8rem,22%,15rem)]" />
      <p className="display mt-3 text-[clamp(1.375rem,3vw,2.25rem)]">{ended ? t('That was the last video') : t('Nothing on screen yet')}</p>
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
  onToggleCinema,
  upload,
  boost,
  film,
  touch,
  video,
  call,
}: {
  playback: Playback | null
  duration: number | null
  onResync: () => void
  theater: boolean
  onToggleTheater?: () => void
  cinemaButton?: ReactNode
  onToggleCinema?: () => void
  /** The current video is still being uploaded. */
  upload?: UploadView
  boost: { boost: number; step: () => void } | null
  film: FilmVolumeState
  touch: boolean
  /** The uploaded video, when that is what plays. */
  video: { current: HTMLVideoElement | null } | null
  call?: ReactNode
}) {
  const t = useT()
  const ctrl = useController()
  const canControl = useCanControl()
  const isHost = !!useSelf()?.is_host
  const [now, setNow] = useState(() => ctrl.clock.now())
  const [scrub, setScrub] = useState<number | null>(null)

  useEffect(() => {
    if (playback?.status !== 'playing') return
    const id = setInterval(() => setNow(ctrl.clock.now()), 250)
    return () => clearInterval(id)
  }, [playback?.status, ctrl])

  const hasItem = !!playback?.item && playback.status !== 'idle'
  const live = useRoom((s) => !!s.playback?.item && s.liveItem === s.playback.item.id)
  const position = hasItem ? expectedPosition(playback, playback.status === 'playing' ? now : playback.updated_at) : 0
  const shown = scrub ?? position
  const max = duration && duration > 0 ? duration : Math.max(position, 1)
  const playing = playback?.status === 'playing'

  // A phone on its side: everything in one thin row, so the film stays large.
  const short = useMedia('(max-height: 500px) and (orientation: landscape)')
  const thin = short && theater
  const small = useMedia('(max-width: 639px)')
  const phone = small || short
  const { status: callStatus, muted, toggleMute, join } = useCall()
  const menu: MenuAction[] = !phone
    ? []
    : [
        { icon: <RefreshCw className="size-[18px]" />, label: t('Re-sync with the room'), disabled: !hasItem, onSelect: onResync },
        ...(canControl
          ? [{ icon: <Timer className="size-[18px]" />, label: t('Count down 3-2-1 together'), disabled: !hasItem, onSelect: () => ctrl.startCountdown() }]
          : []),
        ...(boost
          ? [
              {
                icon: <Volume2 className="size-[18px]" />,
                label: boost.boost > 1 ? t('Louder: {pct}%', { pct: boost.boost * 100 }) : t('Louder than 100%'),
                onSelect: boost.step,
                stay: true,
              },
            ]
          : []),
        ...(thin && call && callStatus === 'joined'
          ? [
              {
                icon: muted ? <MicOff className="size-[18px]" /> : <Mic className="size-[18px]" />,
                label: muted ? t('Unmute microphone') : t('Mute microphone'),
                onSelect: toggleMute,
              },
            ]
          : []),
        ...(thin && call && callStatus === 'idle'
          ? [{ icon: <Phone className="size-[18px]" />, label: t('Join call'), onSelect: () => void join(false) }]
          : []),
        ...(onToggleCinema ? [{ icon: <Popcorn className="size-[18px]" />, label: t('Cinema mode'), onSelect: onToggleCinema }] : []),
      ]
  const share = (seconds: number) => `${Math.min(100, (seconds / max) * 100)}%`

  const timing = isHost && hasItem && playback.item?.subtitle_url ? <SubtitleShift key={playback.item.id} itemId={playback.item.id} /> : null

  const volumeAndTiming = (isHost || film.volume < 100 || timing) && (
    <div className="flex flex-col gap-3">
      {isHost ? <FilmVolumePanel film={film} /> : <FilmVolumeNote volume={film.volume} />}
      {timing}
    </div>
  )

  const toggle = () => {
    if (!playback) return
    ctrl.control(playing ? 'pause' : 'play', expectedPosition(playback, ctrl.clock.now()))
  }

  const commitScrub = () => {
    if (scrub != null) ctrl.control('seek', scrub)
    setScrub(null)
  }

  return (
    <div className={cx('flex bg-panel px-3', thin ? 'items-center gap-3 py-1.5' : 'flex-col gap-1.5 py-2')}>
      {live && (
        <p className="flex min-h-6 min-w-0 flex-1 items-center gap-2 text-small">
          <span className={cx('size-2 shrink-0 rounded-full', playing ? 'bg-danger' : 'bg-room-muted')} aria-hidden="true" />
          <span className="font-semibold">{t('Live')}</span>
          <span className="truncate text-room-muted">{t('Everyone watches the live moment')}</span>
        </p>
      )}
      <div className={cx('flex min-w-0 flex-1 items-center gap-3', live && 'hidden')}>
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
          className="seek min-w-0 flex-1"
          style={{ '--at': share(hasItem ? shown : 0), '--here': share(upload ? Math.max(upload.playable, shown) : hasItem ? shown : 0) } as CSSProperties}
        />
        <span className="tabular shrink-0 text-small text-room-muted">{duration ? formatTime(duration) : '–:––'}</span>
      </div>
      {upload && (!thin || upload.stalled) && (
        <p className={cx('tabular flex items-center gap-1.5 text-xs font-semibold', thin && 'max-w-24', upload.stalled ? 'text-danger' : 'text-room-muted')}>
          {upload.stalled ? (
            <CloudOff className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CloudUpload className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          {upload.stalled
            ? t('Upload stopped at {pct}%', { pct: upload.percent })
            : t('Uploading: {pct}%, ready up to {time}', { pct: upload.percent, time: formatTime(upload.playable) })}
        </p>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 max-sm:[&_button.h-9]:h-10 max-sm:[&_button.size-9]:size-10 min-[360px]:max-sm:[&_button.h-9]:h-11 min-[360px]:max-sm:[&_button.size-9]:size-11">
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
        {canControl && !phone && (
          <IconButton
            size="sm"
            label={t('Start together: count down 3-2-1 for everyone')}
            disabled={!hasItem}
            onClick={() => ctrl.startCountdown()}
          >
            <Timer className="size-[18px]" />
          </IconButton>
        )}
        {!phone && (
          <IconButton size="sm" label={t('Re-sync with the room')} onClick={onResync} disabled={!hasItem}>
            <RefreshCw className="size-[18px]" />
          </IconButton>
        )}
        {!phone && (isHost ? <FilmVolumeButton film={film} /> : <FilmVolumeNote volume={film.volume} />)}
        {!phone && boost && <BoostButton {...boost} />}
        {!phone && timing}
        {!canControl && (
          <span
            className="hidden items-center gap-1.5 px-1 text-small text-room-muted xl:inline-flex"
            title={t('The host controls playback')}
          >
            <Lock className="size-3.5" aria-hidden="true" /> {t('Host controls playback')}
          </span>
        )}
        {/* On phones the call gets its own row below. */}
        {call && !thin && <div className="order-last flex basis-full justify-center pb-1 sm:order-none sm:pb-0 sm:ml-auto sm:basis-auto">{call}</div>}
        <div className={cx('ml-auto flex items-center gap-1.5', !!call && 'sm:ml-0')}>
          <ReactionPicker />
          {!phone && cinemaButton}
          {onToggleTheater && (
            <IconButton size="sm" label={theater ? t('Exit theater mode') : t('Theater mode: full screen with chat')} onClick={onToggleTheater}>
              {theater ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
            </IconButton>
          )}
          {(phone || (touch && video)) && <MoreMenu actions={menu} getVideo={touch ? video : null} extra={phone && volumeAndTiming} />}
        </div>
      </div>
    </div>
  )
}
