// Pure playback-sync math, shared by the player and its tests.

import type { Playback } from '../../realtime/protocol'

/** Local drift we tolerate before seeking (seconds). Seeking re-buffers, so not too eager. */
export const DRIFT_TOLERANCE = 1.0
/** A jump this large while the user has the player focused is treated as their seek. */
export const USER_SEEK_THRESHOLD = 2.0
/** Minimum time between two automatic corrections (ms). */
export const CORRECTION_COOLDOWN_MS = 2_500

/** Drift worth closing by playing a little faster or slower, and when that is done (seconds). */
export const CATCH_UP_FROM = 0.25
export const CATCH_UP_DONE = 0.08

/**
 * The speed that closes a small gap without a jump. Without it two people may
 * each be a second off in opposite directions: two seconds apart. `behind` is
 * how far the local player is behind the room (negative: ahead), `step` how much
 * the speed may change, `rate` the speed now.
 */
export function catchUpRate(behind: number, step: number, rate: number): number {
  const wanted = behind > 0 ? 1 + step : 1 - step
  if (rate === 1) return Math.abs(behind) > CATCH_UP_FROM ? wanted : 1
  return Math.abs(behind) < CATCH_UP_DONE || rate !== wanted ? 1 : rate
}

/** A gap must last this long before anything is done: a player's time is a little uneven (ms). */
const GAP_LASTS_MS = 1_200
/** Between two rounds of catching up by speed (ms). */
const RATE_REST_MS = 10_000
/** Jumps in a row wait twice as long each time, up to this (ms). */
const JUMP_REST_MAX_MS = 60_000
/** After this long in step, earlier jumps are forgotten (ms). */
const CALM_MS = 20_000
/** The longest loading time a jump makes up for (seconds). */
const LAG_MAX = 4
/** Without speed changes a jump is the only way: from this gap on (seconds). */
const FIRM_TOLERANCE = 0.5
/** Further away than this is not drift, but another place in the song (seconds). */
export const FAR = 4

/**
 * Keeps a following player in step without being heard. Every jump and every
 * change of speed is a small gap in the sound, so: only for gaps that last,
 * aimed past the loading time of the jump before, and ever more rarely when it
 * doesn't help (a slow connection).
 */
export class Follower {
  /** How long a jump takes until it is heard, as last measured (seconds). */
  lag = 0
  private tries = 0
  private movedAt = -Infinity
  private measuring = false
  private gapSince: number | null = null
  private wasBehind = false
  private ratedAt = -Infinity

  /** `firm`: speed changes crackle on this device (iPhone), so it only jumps. */
  constructor(readonly firm: boolean) {}

  /** The player was just sent somewhere. */
  moved(now: number): void {
    this.movedAt = now
    this.measuring = true
    this.gapSince = null
  }

  /** Whether a small gap may be closed by a jump already. */
  rested(now: number): boolean {
    return now - this.movedAt >= Math.min(CORRECTION_COOLDOWN_MS * 2 ** this.tries, JUMP_REST_MAX_MS)
  }

  /** What to do about being `behind` (seconds, negative: ahead) while it plays. */
  next(behind: number, step: number, rate: number, now: number): { jump: number } | { rate: number } {
    if (this.measuring) {
      this.measuring = false
      if (Math.abs(behind) < FAR) this.lag = Math.min(Math.max(this.lag + behind, 0), LAG_MAX)
    }
    const gap = Math.abs(behind)
    if (gap > FAR) {
      // Not drift. The first jump there is due now, more of them are not.
      if (this.rested(now)) return this.jump(now)
      return { rate: 1 }
    }
    if (gap < FIRM_TOLERANCE && now - this.movedAt > CALM_MS) this.tries = 0
    const from = this.firm ? FIRM_TOLERANCE : CATCH_UP_FROM
    if (gap <= from) this.gapSince = null
    else if (this.gapSince === null || this.wasBehind !== behind > 0) this.gapSince = now
    this.wasBehind = behind > 0
    const lasts = this.gapSince !== null && now - this.gapSince >= GAP_LASTS_MS
    if (lasts && gap > (this.firm && this.tries < 2 ? FIRM_TOLERANCE : DRIFT_TOLERANCE) && this.rested(now)) return this.jump(now)
    if (this.firm || gap > DRIFT_TOLERANCE) return { rate: 1 }
    if (rate !== 1) {
      const next = catchUpRate(behind, step, rate)
      if (next === 1) this.ratedAt = now
      return { rate: next }
    }
    return { rate: lasts && now - this.ratedAt >= RATE_REST_MS ? catchUpRate(behind, step, 1) : 1 }
  }

  private jump(now: number): { jump: number } {
    this.tries++
    this.moved(now)
    return { jump: this.lag }
  }
}

/** A speaker that is stuck says so about every two seconds; without news it is over (ms). */
const HOLDS_MS = 3_500

/**
 * The one speaker of a jam session keeps the room at the same second while it
 * loads. Sending the others back there each time would play them the same bit
 * over and over, so they wait in silence instead.
 */
export function holdsAgain(prev: Playback | null, next: Playback): boolean {
  if (!prev || prev.item?.id !== next.item?.id || prev.status !== 'playing' || next.status !== 'playing') return false
  if (prev.version === next.version) return !!prev.holds
  const since = next.updated_at - prev.updated_at
  return Math.abs(next.position - prev.position) < 0.1 && since > 700 && since < HOLDS_MS + 1_000
}

/** Whether everyone waits for the speaker right now. */
export function isHeld(p: Playback, serverNow: number): boolean {
  return !!p.holds && p.status === 'playing' && serverNow - p.updated_at < HOLDS_MS
}

/** Where the room's video should be right now, in seconds. */
export function expectedPosition(p: Playback, serverNow: number): number {
  if (isHeld(p, serverNow)) return p.position
  let pos = p.position
  if (p.status === 'playing') pos += Math.max(0, serverNow - p.updated_at) / 1000
  if (p.duration != null) pos = Math.min(pos, p.duration)
  return Math.max(0, pos)
}

export type Correction = { kind: 'none' } | { kind: 'seek'; to: number } | { kind: 'user_seek'; to: number }

/**
 * True when the local player time jumped between two samples, i.e. somebody
 * scrubbed the YouTube timeline. Buffering makes time stall, never go back or
 * run ahead, so a slow connection is not mistaken for a seek.
 */
export function detectJump(prevTime: number, prevAt: number, curTime: number, now: number, wasPlaying: boolean): boolean {
  const expected = prevTime + (wasPlaying ? Math.max(0, now - prevAt) / 1000 : 0)
  return curTime > expected + USER_SEEK_THRESHOLD || curTime < prevTime - USER_SEEK_THRESHOLD
}

/** Falling this far behind a live stream sends the player back to the live moment (seconds). */
export const LIVE_LAG_MAX = 20
export const LIVE_COOLDOWN_MS = 10_000
/** Any time past the end of a live stream means "now"; its reported duration does not. */
export const LIVE_EDGE = 1e10

/**
 * Live streams have no position to share: players count from the start of the
 * broadcast, differ by seconds and only keep the last hours. Everyone just
 * stays near "now". `anchor` is where the player was right after it last went
 * there, so a player that cannot get closer is never sent again and again.
 */
export function fellBehindLive(anchor: { time: number; at: number }, time: number, at: number): boolean {
  return (at - anchor.at) / 1000 - (time - anchor.time) > LIVE_LAG_MAX
}

export interface CorrectionInput {
  playback: Playback
  serverNow: number
  localTime: number
  /** The local timeline jumped while the user had the YouTube iframe focused. */
  userJumped: boolean
  canControl: boolean
  msSinceLastCorrection: number
}

/**
 * Decides what to do about the gap between the local player and the room.
 * - A jump made by someone allowed to control becomes a room-wide seek.
 * - Otherwise drift beyond tolerance is corrected locally (rate-limited),
 *   which also reverts seeks by people who may not control playback.
 */
export function decideCorrection(i: CorrectionInput): Correction {
  if (i.playback.status === 'idle' || !i.playback.item) return { kind: 'none' }
  const target = expectedPosition(i.playback, i.serverNow)
  const abs = Math.abs(i.localTime - target)
  if (i.userJumped && i.canControl && abs > USER_SEEK_THRESHOLD) {
    return { kind: 'user_seek', to: i.localTime }
  }
  const tolerance = i.playback.status === 'playing' ? DRIFT_TOLERANCE : 0.5
  if (abs > tolerance && i.msSinceLastCorrection >= CORRECTION_COOLDOWN_MS) {
    return { kind: 'seek', to: target }
  }
  return { kind: 'none' }
}

/** YouTube IFrame API error codes, translated for people. */
export function playerErrorMessage(code: number): string {
  switch (code) {
    case 2:
      return 'This video link is invalid.'
    case 5:
      return "This video can't be played in your browser."
    case 100:
      return 'This video was removed or is private.'
    case 101:
    case 150:
    case 153:
      return "The owner of this video doesn't allow playing it on other sites."
    default:
      return "This video can't be played right now."
  }
}
