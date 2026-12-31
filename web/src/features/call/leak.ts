// Notices that the film comes out of the speakers and back in through the
// microphone, so friends hear it twice. The loudness of both is compared over
// a few seconds: what somebody says does not rise and fall with the film.

import { useEffect, useRef, type RefObject } from 'react'
import { audioContext } from './speaking'

const TICK_MS = 50
/** Compared at once: 8 s. */
const WINDOW = 160
/** The sound reaches the microphone up to half a second later. */
const MAX_LAG = 10
const EVALUATE_EVERY = 20
/** Quieter than this (dB) is silence. */
const FLOOR = -60
const LEAK = 0.6
const CLEAN = 0.5
/** Seconds in a row before the answer changes: quick to notice, slow to forgive. */
const NOTICE_AFTER = 3
const FORGIVE_AFTER = 15

const mean = (a: number[]) => a.reduce((n, v) => n + v, 0) / a.length

/**
 * How well the microphone follows the film, 0 to 1. Null when that cannot be
 * told: the film is silent or equally loud all the time. In dB, oldest first.
 */
export function leakScore(film: number[], mic: number[]): number | null {
  const spread = (a: number[]) => Math.sqrt(mean(a.map((v) => (v - mean(a)) ** 2)))
  if (mean(film) < FLOOR + 10 || spread(film) < 2) return null
  if (mean(mic) < FLOOR + 3 || spread(mic) < 1) return 0
  let best = 0
  for (let lag = 0; lag <= MAX_LAG; lag++) {
    const a = film.slice(0, film.length - lag)
    const b = mic.slice(lag)
    const ma = mean(a)
    const mb = mean(b)
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = 0; i < a.length; i++) {
      const x = a[i]! - ma
      const y = b[i]! - mb
      ab += x * y
      aa += x * x
      bb += y * y
    }
    if (aa && bb) best = Math.max(best, ab / Math.sqrt(aa * bb))
  }
  return best
}

/** Turns scores, one a second, into a steady answer. */
export function leakJudge(leaking = false) {
  let streak = 0
  return (score: number | null): boolean => {
    if (score === null) return leaking
    streak = (leaking ? score < CLEAN : score > LEAK) ? streak + 1 : 0
    if (streak >= (leaking ? FORGIVE_AFTER : NOTICE_AFTER)) {
      leaking = !leaking
      streak = 0
    }
    return leaking
  }
}

type Capturable = HTMLVideoElement & { captureStream?: () => MediaStream }

/**
 * Watches one uploaded film while it plays. YouTube keeps its sound to itself,
 * and Safari and Firefox do not let a page listen in on a <video>.
 */
export function useLeak(player: RefObject<HTMLVideoElement | null>, mic: MediaStream | null, active: boolean, onChange: (leaking: boolean) => void) {
  const tell = useRef(onChange)
  useEffect(() => {
    tell.current = onChange
  }, [onChange])
  const track = mic?.getAudioTracks()[0]
  /** Outlives a pause and a change of microphone; leaving the call starts afresh. */
  const told = useRef(false)

  useEffect(() => {
    if (!track) told.current = false
    const video = player.current
    const capture = (video as Capturable | null)?.captureStream
    const ac = audioContext()
    if (!video || !capture || !track || !ac || !active) return
    let stream: MediaStream
    try {
      stream = capture.call(video)
    } catch {
      return
    }
    const meter = () => {
      const analyser = ac.createAnalyser()
      analyser.fftSize = 2048
      const data = new Float32Array(analyser.fftSize)
      return {
        analyser,
        level: () => {
          analyser.getFloatTimeDomainData(data)
          let sum = 0
          for (const v of data) sum += v * v
          return Math.max(FLOOR, 10 * Math.log10(sum / data.length + 1e-12))
        },
      }
    }
    const film = meter()
    const voice = meter()
    const micSource = ac.createMediaStreamSource(new MediaStream([track]))
    micSource.connect(voice.analyser)
    let filmSource: MediaStreamAudioSourceNode | null = null
    // The tracks may come later, and new ones after the film was loaded again.
    const listen = () => {
      // Only the sound is wanted; copying pictures would cost battery.
      stream.getVideoTracks().forEach((t) => t.stop())
      const sound = stream.getAudioTracks().findLast((t) => t.readyState === 'live')
      if (!sound || filmSource?.mediaStream.getAudioTracks()[0] === sound) return
      filmSource?.disconnect()
      filmSource = ac.createMediaStreamSource(new MediaStream([sound]))
      filmSource.connect(film.analyser)
    }
    listen()
    stream.addEventListener('addtrack', listen)

    const films: number[] = []
    const voices: number[] = []
    const judge = leakJudge(told.current)
    let ticks = 0
    let last = performance.now()
    const id = setInterval(() => {
      const now = performance.now()
      // A hidden tab ticks once a second, and a closed microphone says nothing.
      if (now - last > TICK_MS * 4 || !track.enabled || video.paused || video.muted || !video.volume) films.length = voices.length = 0
      last = now
      if (!track.enabled || video.paused || video.muted || !video.volume) return
      films.push(film.level())
      voices.push(voice.level())
      if (films.length > WINDOW) {
        films.shift()
        voices.shift()
      }
      if (films.length < WINDOW || ++ticks % EVALUATE_EVERY) return
      const leaking = judge(leakScore(films, voices))
      if (leaking !== told.current) {
        told.current = leaking
        tell.current(leaking)
      }
    }, TICK_MS)
    return () => {
      clearInterval(id)
      stream.removeEventListener('addtrack', listen)
      micSource.disconnect()
      filmSource?.disconnect()
      stream.getTracks().forEach((t) => t.stop())
    }
  }, [player, track, active])
}
