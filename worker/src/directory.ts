// The one object shared by all rooms: API keys, the notification key, the
// trending list, YouTube's daily budget, and how much video is stored.
import { DurableObject } from 'cloudflare:workers'
import { clean_label, errors, guard, hash_secret, new_secret, vapid, type Result } from './core'
import type { Env } from './env'
import { Bucket, Keyed } from './limits'
import * as youtube from './youtube'

// Decimal, the smaller reading of the free "10 GB".
const GB = 1e9
const DAY = 24 * 3600_000

interface TrendingJob {
  next: number
  genres: youtube.Trending['genres']
  /** Thumbnails looked at: fit for the front page or not. */
  seen: Record<string, boolean>
}

export class Directory extends DurableObject<Env> {
  private sql: SqlStorage
  private createRoom = new Keyed(10, 60)
  private createKey = new Keyed(5, 3600)
  private apiCalls = new Keyed(60, 60)
  private uploadIps = new Keyed(20, 3600)
  private searches = new Bucket(90, 90 / 86_400)
  private playlists = new Bucket(200, 200 / 86_400)
  private cache = new Map<string, { at: number; results: youtube.SearchResult[] }>()
  private trendingTry = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, label TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS stored (id TEXT PRIMARY KEY, size INTEGER NOT NULL, at INTEGER NOT NULL);`)
  }

  private get(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM settings WHERE key = ?', key).toArray()[0]?.value ?? null
  }
  private put(key: string, value: string) {
    this.sql.exec('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
  }

  mayCreateRoom(ip: string): boolean {
    return this.createRoom.take(ip)
  }

  // ---------------------------------------------------------------- API keys

  newKey(ip: string, label: string): Promise<Result<{ id: string; label: string; api_key: string }>> {
    return guard(() => {
      this.createKey.check(ip)
      const clean = clean_label(label)
      const id = crypto.randomUUID()
      const api_key = new_secret('ptk_')
      this.sql.exec('INSERT INTO api_keys (id, label, hash, created_at) VALUES (?, ?, ?, ?)', id, clean, hash_secret(api_key), Date.now())
      return { id, label: clean, api_key }
    })
  }

  /** The id of a valid key. */
  authorize(key: string): Promise<Result<string>> {
    return guard(() => {
      const row = this.sql.exec<{ id: string }>('SELECT id FROM api_keys WHERE hash = ? AND revoked = 0', hash_secret(key)).toArray()[0]
      if (!row) throw errors.unauthorized()
      this.apiCalls.check(row.id)
      return row.id
    })
  }

  // ------------------------------------------------------------ notifications

  /** `[private, public]`; made once, because browsers tie subscriptions to it. */
  pushKeys(): [string, string] {
    const pair = vapid(this.get('vapid') ?? undefined) as [string, string]
    if (!this.get('vapid')) this.put('vapid', pair[0])
    return pair
  }

  // ----------------------------------------------------------- stored videos

  /** Reserves space for an upload, so all of them together stay under the limit. */
  reserve(id: string, size: number, ip: string): Promise<Result<true>> {
    return guard(() => {
      this.uploadIps.check(ip)
      const used = this.sql.exec<{ n: number }>('SELECT COALESCE(SUM(size), 0) AS n FROM stored').one().n
      if (used + size > Number(this.env.UPLOAD_TOTAL_MAX_GB) * GB) {
        throw errors.conflict('The server is out of space for videos right now')
      }
      this.sql.exec('INSERT INTO stored VALUES (?, ?, ?)', id, size, Date.now())
      return true as const
    })
  }

  release(ids: string[]) {
    for (const id of ids) this.sql.exec('DELETE FROM stored WHERE id = ?', id)
  }

  // ----------------------------------------------------------------- YouTube

  search(q: string): Promise<Result<youtube.SearchResult[]>> {
    return guard(async () => {
      const key = this.env.YOUTUBE_API_KEY
      if (!key) throw errors.unavailable("Search isn't set up on this server. Paste a YouTube link instead.")
      const hit = this.cache.get(q)
      if (hit && Date.now() - hit.at < 600_000) return hit.results
      if (!this.searches.take()) throw errors.unavailable("Search has reached today's YouTube limit. Paste a link instead.")
      const results = await youtube.search(key, q)
      if (this.cache.size >= 200) this.cache.clear()
      this.cache.set(q, { at: Date.now(), results })
      return results
    })
  }

  playlist(listId: string, max: number): Promise<Result<youtube.PlaylistVideo[]>> {
    return guard(async () => {
      const key = this.env.YOUTUBE_API_KEY
      if (!key) throw errors.unavailable("Playlist import isn't set up on this server. Add the videos one by one.")
      if (!this.playlists.take()) {
        throw errors.unavailable("Playlist import has reached today's YouTube limit. Add the videos one by one.")
      }
      return youtube.playlist(key, listId, max)
    })
  }

  /** The stored list as JSON; an empty one while the first is being made. */
  async trending(): Promise<string> {
    const raw = this.get('trending')
    const t = raw ? (JSON.parse(raw) as youtube.Trending) : null
    const usable = t?.region === this.env.TRENDING_REGION && t.rules === youtube.TRENDING_RULES
    if ((!usable || Date.now() - t.fetched_at > 2 * DAY) && Date.now() - this.trendingTry > 3600_000) await this.refreshTrending()
    return usable ? raw! : JSON.stringify({ region: this.env.TRENDING_REGION, fetched_at: 0, genres: [] })
  }

  /** Starts a new list. Each genre is its own alarm, with its own request limit. */
  private async refreshTrending() {
    if (!this.env.YOUTUBE_API_KEY) return
    this.trendingTry = Date.now()
    this.put('trending_job', JSON.stringify({ next: 0, genres: [], seen: {} } satisfies TrendingJob))
    await this.ctx.storage.setAlarm(Date.now())
  }

  async alarm() {
    const raw = this.get('trending_job')
    if (!raw) return
    const job = JSON.parse(raw) as TrendingJob
    const genre = youtube.GENRES[job.next++]
    if (genre) {
      // Known before the work: a genre that fails is skipped, not repeated.
      this.put('trending_job', JSON.stringify(job))
      try {
        const videos = await youtube.chart(this.env, genre[1], job.seen)
        // Start with a picture no earlier genre uses.
        const covers = job.genres.map((g) => g.videos[0]!.id)
        const i = videos.findIndex((v) => !covers.includes(v.id))
        if (i > 0) videos.unshift(...videos.splice(i, 1))
        if (videos.length) job.genres.push({ name: genre[0], videos })
      } catch {
        /* YouTube has no chart for this genre */
      }
      this.put('trending_job', JSON.stringify(job))
      await this.ctx.storage.setAlarm(Date.now())
      return
    }
    this.sql.exec("DELETE FROM settings WHERE key = 'trending_job'")
    if (!job.genres.length) return
    const list: youtube.Trending = {
      region: this.env.TRENDING_REGION,
      fetched_at: Date.now(),
      rules: youtube.TRENDING_RULES,
      genres: job.genres,
    }
    this.put('trending', JSON.stringify(list))
  }

  /** Once a day: the trending list, and space held for files that are gone. */
  async daily() {
    await this.refreshTrending()
    const old = this.sql.exec<{ id: string }>('SELECT id FROM stored WHERE at < ? LIMIT 100', Date.now() - 4 * DAY).toArray()
    for (const { id } of old) {
      const found = await this.env.MEDIA.list({ prefix: `u/${id}/`, limit: 1 })
      if (!found.objects.length) this.release([id])
    }
  }
}
