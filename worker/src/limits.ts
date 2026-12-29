/** Token bucket: `capacity` in a burst, refilled at `perSec`. */
export class Bucket {
  private tokens: number
  private last = Date.now()
  constructor(
    private capacity: number,
    private perSec: number,
  ) {
    this.tokens = capacity
  }
  take(): boolean {
    this.refill()
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }
  full(): boolean {
    this.refill()
    return this.tokens >= this.capacity
  }
  private refill() {
    const now = Date.now()
    this.tokens = Math.min(this.capacity, this.tokens + (Math.max(0, now - this.last) / 1000) * this.perSec)
    this.last = now
  }
}

/** One bucket per key (an address, a participant, an API key). */
export class Keyed {
  private buckets = new Map<string, Bucket>()
  constructor(
    private capacity: number,
    private seconds: number,
  ) {}
  check(key: string): void {
    if (!this.take(key)) throw errors.limited()
  }
  take(key: string): boolean {
    if (this.buckets.size > 5000) {
      for (const [k, b] of this.buckets) if (b.full()) this.buckets.delete(k)
      // Still too many: the longest-known go, never all at once.
      for (const k of this.buckets.keys()) {
        if (this.buckets.size <= 4000) break
        this.buckets.delete(k)
      }
    }
    let b = this.buckets.get(key)
    if (!b) this.buckets.set(key, (b = new Bucket(this.capacity, this.capacity / this.seconds)))
    return b.take()
  }
}

/** Budgets of one participant, shared by their tabs (see the server's `Limits`). */
export class EventLimits {
  private any = new Bucket(60, 30)
  private chat = new Bucket(6, 1)
  private queue = new Bucket(5, 0.5)
  private playback = new Bucket(12, 4)
  private signal = new Bucket(300, 60)
  private reactions = new Bucket(10, 3)
  private ask = new Bucket(2, 0.1)

  allow(kind: string): boolean {
    if (kind === 'voice_signal') return this.signal.take()
    if (!this.any.take()) return false
    switch (kind) {
      case 'chat_send':
        return this.chat.take()
      case 'queue_add':
      case 'queue_add_playlist':
      case 'queue_add_upload':
        return this.queue.take()
      case 'react':
        return this.reactions.take()
      case 'playback_ask':
        return this.ask.take()
      case 'skip_vote':
      case 'start_countdown':
      case 'playback_control':
      case 'subtitle_shift':
      case 'queue_play':
      case 'queue_move':
      case 'queue_skip':
      case 'queue_remove':
      case 'queue_restore':
        return this.playback.take()
      default:
        return true
    }
  }
}

import { errors } from './core'
