// Uploaded files of one room. Every piece a browser sends is its own R2
// object; a film is served by joining them, so it can be watched while the
// rest is still arriving (R2 cannot serve an unfinished multipart upload).
import { AppError, errors, Film, subtitles_vtt } from './core'
import type { Env } from './env'
import { directory } from './env'

export const CHUNK_BYTES = 16 * 1024 * 1024
const MB = 1024 * 1024
const HOUR = 3600_000
/** Nothing arrived for this long: people are told the upload has stopped. */
const STALLED = 90_000
const LEFT_IDLE = 5_000
const IDLE_PART = 10 * 60_000
const STALE_PART = 6 * HOUR
const EARLY_MIN_SECS = 10
/** Index of a film; bigger ones do not fit an object's memory comfortably. */
const MOOV_MAX = 24 * MB
const SUBTITLE_MAX = 20 * MB
const SUBTITLE_TRACKS_MAX = 6

export interface Piece {
  at: number
  len: number
  key: string
}

interface Upload {
  id: string
  owner: string
  ip: string
  name: string
  size: number
  ext: string
  kind: 'video' | 'subtitle'
  created: number
  active: number
  done: boolean
  /** The language of each subtitle file. */
  tracks: { lang?: string }[]
  /** The uploads `tracks` were made from. */
  subtitles?: string[]
  info?: unknown
}

export interface MediaView {
  type: string
  size: number
  pieces: Piece[]
  done: boolean
}

const TYPES: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm' }

function formatOf(kind: string, name: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  if (kind === 'video') return ext === 'mp4' || ext === 'm4v' ? 'mp4' : ext === 'webm' ? 'webm' : null
  if (kind === 'subtitle') return ext && ['srt', 'vtt', 'ass', 'ssa'].includes(ext) ? ext : null
  return null
}

function title(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name
  const stem = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base
  return [...stem.replace(/\p{Cc}/gu, '')].slice(0, 120).join('').trim() || 'Video'
}

export class Files {
  private uploads = new Map<string, Upload>()
  private pieces = new Map<string, Piece[]>()
  private films = new Map<string, Film | null>()
  private locks = new Map<string, Promise<unknown>>()
  private waiting = new Map<string, Set<() => void>>()

  constructor(
    private sql: SqlStorage,
    private env: Env,
    private slug: string,
  ) {
    for (const r of sql.exec<{ json: string }>('SELECT json FROM uploads')) {
      const u = JSON.parse(r.json) as Upload
      this.uploads.set(u.id, u)
      this.pieces.set(u.id, [])
    }
    for (const p of sql.exec<{ upload: string; at: number; len: number; key: string }>('SELECT * FROM pieces ORDER BY upload, at')) {
      this.pieces.get(p.upload)?.push({ at: p.at, len: p.len, key: p.key })
    }
  }

  static schema = `CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pieces (upload TEXT NOT NULL, at INTEGER NOT NULL, len INTEGER NOT NULL, key TEXT NOT NULL, PRIMARY KEY (upload, at));`

  private store(u: Upload) {
    this.sql.exec('INSERT INTO uploads VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json', u.id, JSON.stringify(u))
  }

  private received(id: string): number {
    const last = this.pieces.get(id)?.at(-1)
    return last ? last.at + last.len : 0
  }

  /** One change to an upload at a time, although each waits for R2. */
  private async lock<T>(id: string, run: () => Promise<T>): Promise<T> {
    const before = this.locks.get(id) ?? Promise.resolve()
    const mine = before.catch(() => undefined).then(run)
    this.locks.set(id, mine)
    try {
      return await mine
    } finally {
      if (this.locks.get(id) === mine) this.locks.delete(id)
    }
  }

  private wake(id: string) {
    for (const f of this.waiting.get(id) ?? []) f()
    this.waiting.delete(id)
  }

  hasPending(): boolean {
    return [...this.uploads.values()].some((u) => !u.done)
  }

  async create(owner: string, ip: string, req: { name?: unknown; size?: unknown; kind?: unknown }) {
    const kind = req.kind ?? 'video'
    const { name, size } = req
    if (typeof name !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw errors.validation('Send the name and size of the file')
    }
    if (kind !== 'video' && kind !== 'audio' && kind !== 'subtitle') throw errors.validation('Unknown kind of file')
    const ext = formatOf(kind, name)
    if (!ext) {
      throw errors.validation(
        kind === 'subtitle'
          ? 'Subtitles must be an SRT, VTT or ASS file'
          : 'Only MP4 and WebM videos play in every browser. Convert other files to MP4 first.',
      )
    }
    if (size === 0) throw errors.validation('That file is empty')
    const max = kind === 'subtitle' ? SUBTITLE_MAX : Number(this.env.UPLOAD_MAX_MB) * MB
    if (size > max) throw errors.validation(`That file is too big; the limit is ${max / MB} MB`)
    const open = [...this.uploads.values()].filter((u) => !u.done)
    if (open.filter((u) => u.owner === owner).length >= 2 || open.filter((u) => u.ip === ip).length >= 4) {
      throw errors.conflict('Finish your other uploads first')
    }
    const now = Date.now()
    const u: Upload = {
      id: crypto.randomUUID(),
      owner,
      ip,
      name: title(name),
      size,
      ext,
      kind: kind as Upload['kind'],
      created: now,
      active: now,
      done: false,
      tracks: [],
    }
    // Known before the space is asked for, so requests sent together count.
    this.uploads.set(u.id, u)
    this.pieces.set(u.id, [])
    const r = await directory(this.env).reserve(u.id, size, ip)
    if ('err' in r) {
      this.uploads.delete(u.id)
      this.pieces.delete(u.id)
      throw new AppError(r.err.status, r.err.code, r.err.message)
    }
    this.store(u)
    return { id: u.id, chunk_size: CHUNK_BYTES }
  }

  private progress(u: Upload) {
    const film = this.films.get(u.id)
    const received = this.received(u.id)
    return {
      received,
      size: u.size,
      done: u.done,
      ...(u.done && u.info ? { info: u.info } : {}),
      ...(!u.done && film?.early()
        ? { early: { playable: film.playable(received), duration: film.duration(), info: JSON.parse(film.info()) as unknown } }
        : {}),
    }
  }

  /** Before a piece is read: where to put it, or the answer without it. */
  expect(owner: string, id: string, at: number, len: number): { key: string } | { reply: object } {
    const u = this.uploads.get(id)
    if (!u) throw errors.conflict('That upload expired; start it again')
    if (u.owner !== owner) throw errors.forbidden('That upload belongs to someone else')
    const received = this.received(id)
    // The reply to the last piece got lost: the file is complete already.
    if (u.done) return { reply: this.progress(u) }
    if (at !== received) throw errors.validation(`expected offset ${received}`, 409)
    if (len < 1 || len > CHUNK_BYTES || at + len > u.size) throw errors.validation('That chunk does not fit the file')
    u.active = Date.now()
    return { key: `u/${id}/${at}-${crypto.randomUUID().slice(0, 8)}` }
  }

  /** The piece is stored under `key`. The caller deletes it when this throws. */
  arrived(owner: string, id: string, piece: Piece): Promise<object> {
    return this.lock(id, async () => {
      const u = this.uploads.get(id)
      if (!u) throw errors.conflict('That upload expired; start it again')
      if (u.owner !== owner) throw errors.forbidden('That upload belongs to someone else')
      if (u.done || piece.at !== this.received(id)) throw errors.validation(`expected offset ${this.received(id)}`, 409)
      const complete = piece.at + piece.len === u.size
      const list = [...this.pieces.get(id)!, piece]
      if (piece.at === 0 && u.kind === 'video') {
        const head = await this.read(list, 0, 8)
        const real =
          u.ext === 'mp4'
            ? head && String.fromCharCode(...head.slice(4, 8)) === 'ftyp'
            : head && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
        if (!real) {
          await this.remove(id)
          throw errors.validation(`That file is not a real ${u.ext.toUpperCase()} video`)
        }
      }
      if (u.kind === 'video' && u.ext === 'mp4' && !this.films.has(id)) {
        const film = await this.scan(list, u.size, complete)
        if (film !== undefined) this.films.set(id, film)
      }
      // It may have been cancelled while we were reading.
      if (!this.uploads.has(id)) throw errors.conflict('That upload expired; start it again')
      this.sql.exec('INSERT INTO pieces VALUES (?, ?, ?, ?)', id, piece.at, piece.len, piece.key)
      this.pieces.set(id, list)
      u.active = Date.now()
      if (complete) {
        u.done = true
        const film = this.films.get(id)
        if (film) u.info = JSON.parse(film.info())
      }
      this.store(u)
      this.wake(id)
      const reply = this.progress(u)
      if (complete) this.forgetFilm(id)
      return reply
    })
  }

  private forgetFilm(id: string) {
    this.films.get(id)?.free()
    this.films.delete(id)
  }

  /** Bytes of a file, or null when they are not (all) here. */
  private async read(pieces: Piece[], at: number, len: number): Promise<Uint8Array | null> {
    const out = new Uint8Array(len)
    let filled = 0
    for (const p of pieces) {
      const from = at + filled
      if (filled === len) break
      if (from < p.at || from >= p.at + p.len) continue
      const n = Math.min(len - filled, p.at + p.len - from)
      const obj = await this.env.MEDIA.get(p.key, { range: { offset: from - p.at, length: n } })
      if (!obj) return null
      out.set(new Uint8Array(await obj.arrayBuffer()), filled)
      filled += n
    }
    return filled === len ? out : null
  }

  /**
   * Looks for the index of an MP4. `undefined`: it has not arrived yet;
   * `null`: this file cannot be watched early. A complete file is searched
   * behind the media data too, to know what is inside.
   */
  private async scan(pieces: Piece[], size: number, complete: boolean): Promise<Film | null | undefined> {
    const last = pieces.at(-1)!
    const received = last.at + last.len
    let pos = 0
    for (let i = 0; i < 32; i++) {
      if (pos + 16 > received) return complete ? null : undefined
      const head = await this.read(pieces, pos, 16)
      if (!head) return null
      const view = new DataView(head.buffer)
      const kind = String.fromCharCode(...head.slice(4, 8))
      let len = view.getUint32(0)
      const skip = len === 1 ? 16 : 8
      if (len === 1) len = Number(view.getBigUint64(8))
      if (len < 8 || kind === 'moof' || (pos === 0 && kind !== 'ftyp')) return null
      if (kind === 'mdat' && !complete) return null
      if (kind === 'moov') {
        if (len > MOOV_MAX) return null
        if (pos + len > received) return complete ? null : undefined
        const moov = await this.read(pieces, pos + skip, len - skip)
        return moov ? new Film(moov, size) : null
      }
      pos += len
    }
    return null
  }

  /** Seconds of an unfinished film that are here; undefined when complete or unknown. */
  playable(id: string): number | undefined {
    const u = this.uploads.get(id)
    if (!u || u.done) return undefined
    const film = this.films.get(id)
    return film?.early() ? film.playable(this.received(id)) : undefined
  }

  exists(id: string): boolean {
    return this.uploads.has(id)
  }

  /** After a restart the films of unfinished uploads are read again. */
  async reopen() {
    for (const u of this.uploads.values()) {
      const list = this.pieces.get(u.id)!
      if (u.done || u.ext !== 'mp4' || this.films.has(u.id) || !list.length) continue
      const film = await this.scan(list, u.size, false)
      if (film !== undefined) this.films.set(u.id, film)
    }
  }

  views(ids: string[]) {
    return ids.flatMap((id) => {
      const u = this.uploads.get(id)
      if (!u || u.done) return []
      return {
        video_id: id,
        percent: Math.min(99, Math.floor((this.received(id) * 100) / u.size)),
        playable: Math.floor(this.playable(id) ?? 0),
        stalled: Date.now() - u.active >= STALLED,
      }
    })
  }

  /** Unfinished uploads nothing arrives for, as [id, owner]. */
  quiet(): [string, string][] {
    return [...this.uploads.values()].filter((u) => !u.done && Date.now() - u.active >= LEFT_IDLE).map((u) => [u.id, u.owner])
  }

  /** Deletes an upload at once, complete or not, unless the room has it `inUse` as a finished film. */
  async cancel(owner: string, id: string, inUse: string[]): Promise<boolean> {
    const u = this.uploads.get(id)
    if (!u || (u.done && inUse.includes(id))) return false
    if (u.owner !== owner) throw errors.forbidden('That upload belongs to someone else')
    await this.remove(id)
    return true
  }

  finished(id: string): boolean {
    const u = this.uploads.get(id)
    return !!u?.done && u.kind === 'video'
  }

  /** A film that can be queued, as the parts of a queue item. */
  watchable(id: string) {
    const u = this.uploads.get(id)
    if (!u || u.kind !== 'video' || !(u.done || (this.playable(id) ?? 0) >= EARLY_MIN_SECS)) {
      throw errors.video('That upload is not finished or has expired')
    }
    const url = (ext: string) => `/api/media/${this.slug}/${id}.${ext}`
    const tracks = u.tracks.map((t, n) => ({ url: url(n ? `${n}.vtt` : 'vtt'), ...(t.lang ? { lang: t.lang } : {}) }))
    return {
      video_id: id,
      title: u.name,
      media_url: url(u.ext),
      ...(tracks[0] ? { subtitle_url: tracks[0].url, subtitle_tracks: tracks } : {}),
    }
  }

  /**
   * Puts subtitle files on a film, also on one that is still arriving when it
   * can be watched early. Everything else about merging needs ffmpeg.
   */
  async addSubtitles(owner: string, req: Record<string, unknown>): Promise<{ id: string }> {
    const mine = (id: unknown, kind: string) => {
      const u = typeof id === 'string' ? this.uploads.get(id) : undefined
      if (!u || !(u.done || this.playable(u.id) != null) || u.kind !== kind || u.owner !== owner) {
        throw errors.validation('A file to combine is missing or has expired; upload it again')
      }
      return u
    }
    if (req.audio || req.convert) throw errors.unavailable('Combining files needs ffmpeg on the server')
    const offset = Number(req.subtitle_offset ?? 0)
    if (!Number.isFinite(offset) || Math.abs(offset) > 600) throw errors.validation('Shift by at most 600 seconds')
    const video = mine(req.video, 'video')
    const ids = [...new Set([req.subtitle, ...(Array.isArray(req.subtitles) ? (req.subtitles as unknown[]) : [])].filter(Boolean))]
    if (ids.length > SUBTITLE_TRACKS_MAX) throw errors.validation('Add at most 6 subtitle files')
    // Asked again because the reply got lost: they are on the film already.
    if (ids.length && JSON.stringify(ids) === JSON.stringify(video.subtitles)) return { id: video.id }
    const subs = ids.map((id) => mine(id, 'subtitle'))
    const tracks: Upload['tracks'] = []
    for (const [n, s] of subs.entries()) {
      const raw = await this.read(this.pieces.get(s.id)!, 0, s.size)
      if (!raw) throw errors.validation('That subtitle file could not be read')
      const [text, lang] = subtitles_vtt(raw, s.ext, s.name, offset) as [string, string | undefined]
      await this.env.MEDIA.put(`u/${video.id}/${n}.vtt`, text)
      tracks.push(lang ? { lang } : {})
    }
    if (!this.uploads.has(video.id)) {
      // Cancelled meanwhile: the subtitles just written must go too.
      await erase(this.env, video.id)
      throw errors.conflict('That upload expired; start it again')
    }
    video.tracks = tracks
    video.subtitles = subs.map((s) => s.id)
    this.store(video)
    for (const s of subs) await this.remove(s.id)
    return { id: video.id }
  }

  // ----------------------------------------------------------------- serving

  view(id: string, ext: string): MediaView | { vtt: string } | null {
    const u = this.uploads.get(id)
    if (!u || u.kind !== 'video') return null
    const track = /^(?:([1-5])\.)?vtt$/.exec(ext)
    if (track) {
      const n = Number(track[1] ?? 0)
      return n < u.tracks.length ? { vtt: `u/${id}/${n}.vtt` } : null
    }
    if (ext !== u.ext || !(u.done || this.films.get(id)?.early())) return null
    return { type: TYPES[ext]!, size: u.size, pieces: this.pieces.get(id)!, done: u.done }
  }

  /** Waits (at most 25 s) for bytes past `pos`; null when the film is gone. */
  async more(id: string, pos: number): Promise<Piece[] | null> {
    if (this.uploads.has(id) && this.received(id) <= pos) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 25_000)
        const set = this.waiting.get(id) ?? new Set()
        this.waiting.set(id, set)
        set.add(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    return this.pieces.get(id)?.filter((p) => p.at + p.len > pos) ?? null
  }

  // ---------------------------------------------------------------- cleaning

  private async remove(id: string) {
    this.uploads.delete(id)
    this.pieces.delete(id)
    this.forgetFilm(id)
    this.wake(id)
    this.sql.exec('DELETE FROM uploads WHERE id = ?', id)
    this.sql.exec('DELETE FROM pieces WHERE upload = ?', id)
    await erase(this.env, id)
  }

  /** Deletes what expired. Films in `inUse` stay and their clock restarts. */
  async sweep(inUse: Set<string>) {
    const now = Date.now()
    for (const u of [...this.uploads.values()]) {
      if (u.done && inUse.has(u.id)) {
        if (now - u.active > HOUR) {
          u.active = now
          this.store(u)
        }
        continue
      }
      if (now >= this.expiry(u)) await this.remove(u.id)
    }
  }

  private expiry(u: Upload): number {
    if (!u.done) return Math.min(u.active + IDLE_PART, u.created + STALE_PART)
    if (u.kind === 'subtitle') return u.active + STALE_PART
    return u.active + Number(this.env.UPLOAD_TTL_HOURS) * HOUR
  }

  nextExpiry(): number | null {
    const all = [...this.uploads.values()].map((u) => this.expiry(u))
    return all.length ? Math.min(...all) : null
  }

  async clear() {
    for (const id of [...this.uploads.keys()]) await this.remove(id)
  }
}

/** Deletes every object of an upload, then gives its space back. */
async function erase(env: Env, id: string) {
  for (;;) {
    const { objects, truncated } = await env.MEDIA.list({ prefix: `u/${id}/` })
    if (objects.length) await env.MEDIA.delete(objects.map((o) => o.key))
    if (!truncated) break
  }
  await directory(env).release([id])
}
