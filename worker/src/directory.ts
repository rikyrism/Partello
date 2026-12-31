// The one object shared by all rooms: API keys, the notification key, the
// trending list, translated lyrics, the daily budgets, and how much video is stored.
import { DurableObject } from 'cloudflare:workers'
import { clean_label, errors, guard, hash_secret, new_secret, vapid, type Result } from './core'
import type { Env } from './env'
import { Bucket, Keyed } from './limits'
import { allow, LANGS, lyrics, settle, translate, type Pair, type Spent } from './translate'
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

/** YouTube's answers may be kept for 30 days at most; a week keeps new songs findable. */
const SEARCH_KEPT_MS = 7 * 24 * 3_600_000

const SONGS_SHOWN = 200

/** A song played in music mode in any room; says nothing about who or where. */
export interface Song {
  video_id: string
  title: string
  author: string | null
  thumbnail_url: string
  plays: number
  last_at: number
}

export class Directory extends DurableObject<Env> {
  private sql: SqlStorage
  private createRoom = new Keyed(10, 60)
  private createKey = new Keyed(5, 3600)
  private apiCalls = new Keyed(60, 60)
  private uploadIps = new Keyed(20, 3600)
  /** YouTube itself allows 100 a day until Google grants more; past that its refusal is shown. */
  private searches = new Bucket(140, 140 / 86_400)
  private playlists = new Bucket(200, 200 / 86_400)
  private trendingTry = 0
  /** Being made now: a whole room asks at the same moment. */
  private translating = new Map<string, Promise<Pair[] | null>>()
  private translations = new Keyed(40, 1800)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, label TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS songs (video_id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, thumbnail_url TEXT NOT NULL, plays INTEGER NOT NULL, last_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS songs_top ON songs (plays DESC, last_at DESC);
      CREATE TABLE IF NOT EXISTS searches (id TEXT PRIMARY KEY, at INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS translations (id TEXT PRIMARY KEY, at INTEGER NOT NULL, json TEXT NOT NULL);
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

  // ------------------------------------------------------------------- songs

  countSong(s: Song) {
    this.sql.exec(
      `INSERT INTO songs VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT (video_id) DO UPDATE SET title = excluded.title, author = excluded.author,
        thumbnail_url = excluded.thumbnail_url, plays = plays + 1, last_at = excluded.last_at`,
      s.video_id,
      s.title,
      s.author,
      s.thumbnail_url,
      s.last_at,
    )
  }

  topSongs(): Song[] {
    return this.sql
      .exec<Song & Record<string, SqlStorageValue>>(
        'SELECT * FROM songs ORDER BY plays DESC, last_at DESC LIMIT ?',
        SONGS_SHOWN,
      )
      .toArray()
  }

  /** The lines of a song in another language: none when they are in it already, null when the day's free share is used up. */
  translation(session: string, song: number, lang: string): Promise<Result<string[][] | null>> {
    return guard(() => {
      this.translations.check(session)
      if (!Number.isSafeInteger(song) || song < 1 || !Object.hasOwn(LANGS, lang)) throw errors.validation('Unknown song or language')
      const id = `2:${lang}:${song}`
      const hit = this.sql.exec<{ json: string }>('SELECT json FROM translations WHERE id = ?', id).toArray()[0]
      if (hit) return JSON.parse(hit.json) as Pair[]
      const busy = this.translating.get(id)
      if (busy) return busy
      const made = this.translateSong(id, song, lang).finally(() => this.translating.delete(id))
      this.translating.set(id, made)
      return made
    })
  }

  private async translateSong(id: string, song: number, lang: string): Promise<Pair[] | null> {
    const spent = () => JSON.parse(this.get('translated') ?? 'null') as Spent | null
    const day = new Date().toISOString().slice(0, 10)
    // Booked before the work, so a song that fails counts too.
    const booked = allow(spent(), day)
    if (!booked) return null
    this.put('translated', JSON.stringify(booked))
    try {
      const { pairs, neurons } = await translate(this.env.AI, await lyrics(song), lang)
      console.log('translated', id, pairs.length, Math.round(neurons))
      const now = spent()
      if (now?.day === day) this.put('translated', JSON.stringify(settle(now, neurons)))
      this.sql.exec('INSERT OR REPLACE INTO translations VALUES (?, ?, ?)', id, Date.now(), JSON.stringify(pairs))
      return pairs
    } catch (err) {
      console.warn('a song could not be translated', err instanceof Error ? err.message : '')
      throw errors.unavailable('This song could not be translated')
    }
  }

  // ----------------------------------------------------------------- YouTube

  search(q: string, music = false): Promise<Result<youtube.SearchResult[]>> {
    return guard(async () => {
      const key = this.env.YOUTUBE_API_KEY
      if (!key) throw errors.unavailable("Search isn't set up on this server. Paste a YouTube link instead.")
      const id = `${music ? 'music' : 'all'}:${q}`
      const now = Date.now()
      const hit = this.sql.exec<{ json: string }>('SELECT json FROM searches WHERE id = ? AND at > ?', id, now - SEARCH_KEPT_MS).toArray()[0]
      if (hit) return JSON.parse(hit.json) as youtube.SearchResult[]
      if (!this.searches.take()) throw errors.unavailable("Search has reached today's YouTube limit. Paste a link instead.")
      const results = await youtube.search(key, q, music)
      this.sql.exec('DELETE FROM searches WHERE at <= ?', now - SEARCH_KEPT_MS)
      this.sql.exec('INSERT OR REPLACE INTO searches VALUES (?, ?, ?)', id, now, JSON.stringify(results))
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
