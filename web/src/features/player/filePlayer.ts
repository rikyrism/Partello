// A plain <video> for uploaded files, behind the same small interface the
// room's sync code uses for the YouTube player, so both follow the room the
// same way. Video ids are the file's address here.
//
// Unlike a YouTube iframe, the sound of a same-origin <video> can go through
// Web Audio, which is how the volume booster lifts quiet files past 100%.

import { YTState, type YTPlayer } from './youtubeApi'

export interface FilePlayerEvents {
  onStateChange: (state: number) => void
  onError: (message: string) => void
  onPlaybackRateChange: (rate: number) => void
  /** The person jumped with the video's own controls (told at once, even before the picture is there). */
  onUserSeek: (seconds: number) => void
}

/** How long after a click or key press on the video its events count as the user's. */
const USER_INTENT_MS = 2000
const RETRIES = 5
/** A seek that replaced an unfinished one gets this long. */
const STUCK_SEEK_MS = 1500

export class FilePlayer implements YTPlayer {
  private audio: { ctx: AudioContext; gain: GainNode; limiter: DynamicsCompressorNode } | null = null
  private lastTouch = 0
  private retries = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private seekPending = false
  private lastJump = 0
  private userSeekTimer: ReturnType<typeof setTimeout> | undefined
  private stuckTimer: ReturnType<typeof setTimeout> | undefined
  private readonly off: () => void

  constructor(
    readonly video: HTMLVideoElement,
    events: FilePlayerEvents,
  ) {
    const listen = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: (e: HTMLMediaElementEventMap[K]) => void) => {
      video.addEventListener(type, fn)
      return () => video.removeEventListener(type, fn)
    }
    const touched = () => {
      this.lastTouch = Date.now()
    }
    const offs = [
      listen('playing', () => {
        this.retries = 0
        events.onStateChange(YTState.PLAYING)
      }),
      // Reaching the end pauses first; that is not someone pressing pause.
      listen('pause', () => !video.ended && events.onStateChange(YTState.PAUSED)),
      listen('ended', () => events.onStateChange(YTState.ENDED)),
      listen('waiting', () => events.onStateChange(YTState.BUFFERING)),
      listen('loadedmetadata', () => {
        events.onStateChange(YTState.CUED)
        // Chrome and Firefox without H.265 play the sound over a black frame.
        if (video.videoWidth === 0 && video.videoHeight === 0) {
          events.onError(
            'Your browser can\'t show this video\'s picture (it is H.265 or 10-bit). Try Safari or Edge, or ask the host to upload it again with "Convert for every browser".',
          )
        }
      }),
      // Jumping past what has been uploaded leaves the browser waiting for data
      // that is not there, and a jump back waits behind it. Loading again frees it.
      listen('seeking', () => {
        clearTimeout(this.stuckTimer)
        if (this.seekPending) this.stuckTimer = setTimeout(() => video.seeking && this.reload(), STUCK_SEEK_MS)
        this.seekPending = true
        clearTimeout(this.userSeekTimer)
        // Dragging the bar makes many of these; the last one counts.
        if (Math.abs(video.currentTime - this.lastJump) > 0.1 && this.hasUserFocus()) {
          this.userSeekTimer = setTimeout(() => events.onUserSeek(video.currentTime), 250)
        }
      }),
      listen('seeked', () => {
        this.seekPending = false
        clearTimeout(this.stuckTimer)
      }),
      listen('emptied', () => {
        this.seekPending = false
        clearTimeout(this.stuckTimer)
      }),
      listen('ratechange', () => events.onPlaybackRateChange(video.playbackRate)),
      listen('error', () => {
        if (!this.retry()) events.onError(errorMessage(video.error))
      }),
    ]
    for (const type of ['pointerdown', 'keydown'] as const) {
      video.addEventListener(type, touched)
      offs.push(() => video.removeEventListener(type, touched))
    }
    this.off = () => offs.forEach((f) => f())
  }

  /** True while the person is working the video's own controls. */
  hasUserFocus(): boolean {
    return document.activeElement === this.video || Date.now() - this.lastTouch < USER_INTENT_MS
  }

  /** A dropped connection: load again at the same spot instead of giving up. */
  private retry(): boolean {
    const v = this.video
    const url = v.getAttribute('src')
    if (v.error?.code !== MediaError.MEDIA_ERR_NETWORK || !url || this.retries >= RETRIES) return false
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => v.getAttribute('src') === url && this.reload(), 1000 * 2 ** this.retries++)
    return true
  }

  /** Loads the same file again and goes on where it was. */
  private reload(): void {
    const v = this.video
    const at = v.currentTime
    const playing = !v.paused
    v.load()
    v.addEventListener('loadedmetadata', () => (this.jump(at)), { once: true })
    if (playing) this.playVideo()
  }

  private jump(seconds: number): void {
    this.lastJump = seconds
    this.video.currentTime = seconds
  }

  private load(url: string, start: number): void {
    const v = this.video
    clearTimeout(this.retryTimer)
    this.retries = 0
    if (v.getAttribute('src') !== url) {
      v.src = url
      v.load()
    }
    if (v.readyState >= HTMLMediaElement.HAVE_METADATA) this.jump(start)
    else v.addEventListener('loadedmetadata', () => (this.jump(start)), { once: true })
  }

  loadVideoById({ videoId, startSeconds = 0 }: { videoId: string; startSeconds?: number }): void {
    this.load(videoId, startSeconds)
    this.playVideo()
  }

  cueVideoById({ videoId, startSeconds = 0 }: { videoId: string; startSeconds?: number }): void {
    this.video.pause()
    this.load(videoId, startSeconds)
  }

  playVideo(): void {
    // A refusal (autoplay rules) leaves the video paused; the sync code notices.
    this.video.play().catch(() => {})
  }

  pauseVideo(): void {
    this.video.pause()
  }

  seekTo(seconds: number): void {
    if (this.video.readyState >= HTMLMediaElement.HAVE_METADATA) this.jump(seconds)
  }

  getCurrentTime(): number {
    return this.video.currentTime
  }

  getDuration(): number {
    const d = this.video.duration
    return Number.isFinite(d) ? d : 0
  }

  getPlayerState(): number {
    const v = this.video
    if (!v.getAttribute('src')) return YTState.UNSTARTED
    if (v.ended) return YTState.ENDED
    if (v.paused) return YTState.PAUSED
    return v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ? YTState.BUFFERING : YTState.PLAYING
  }

  mute(): void {
    this.video.muted = true
  }

  unMute(): void {
    this.video.muted = false
  }

  isMuted(): boolean {
    return this.video.muted
  }

  getIframe(): HTMLIFrameElement {
    return this.video as unknown as HTMLIFrameElement
  }

  getVolume(): number {
    return Math.round(this.video.volume * 100)
  }

  setVolume(volume: number): void {
    this.video.volume = Math.min(1, Math.max(0, volume / 100))
  }

  getPlaybackRate(): number {
    return this.video.playbackRate
  }

  setPlaybackRate(rate: number): void {
    this.video.playbackRate = rate
  }

  /**
   * Plays the sound `factor` times louder (1 = as recorded). Call it from a
   * click: browsers only start audio processing after a user gesture, and
   * once the video is routed through it, it stays routed.
   */
  get boost(): number {
    return this.audio?.gain.gain.value ?? 1
  }

  setBoost(factor: number): void {
    if (!this.audio) {
      if (factor <= 1) return
      const ctx = new AudioContext()
      const gain = ctx.createGain()
      // A limiter after the boost: loud scenes get held back instead of
      // clipping into crackle, so 300% stays clean.
      const limiter = ctx.createDynamicsCompressor()
      limiter.threshold.value = -3
      limiter.knee.value = 3
      limiter.ratio.value = 20
      limiter.attack.value = 0.002
      limiter.release.value = 0.2
      ctx.createMediaElementSource(this.video).connect(gain).connect(limiter).connect(ctx.destination)
      this.audio = { ctx, gain, limiter }
    }
    void this.audio.ctx.resume()
    this.audio.gain.gain.value = Math.max(1, factor)
  }

  destroy(): void {
    this.off()
    clearTimeout(this.retryTimer)
    clearTimeout(this.stuckTimer)
    clearTimeout(this.userSeekTimer)
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    void this.audio?.ctx.close()
    this.audio = null
  }
}

function errorMessage(error: MediaError | null): string {
  switch (error?.code) {
    case MediaError.MEDIA_ERR_NETWORK:
      return 'The video stopped loading. Check your connection.'
    case MediaError.MEDIA_ERR_DECODE:
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "This video can't be played in your browser. MP4 with H.264 video plays everywhere."
    default:
      return "This video can't be played right now."
  }
}
