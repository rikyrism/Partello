// One object per room: its people, playback, chat and files. The rules are the
// Rust server's (`core`); this is the counterpart of its hub, connection loop
// and database.
import { DurableObject } from 'cloudflare:workers'
import {
  AppError,
  check_subscription,
  display_name,
  errors,
  event_kind,
  guard,
  hash_secret,
  new_secret,
  playlist_link,
  PushMessage,
  Room as Rules,
  search_query,
  shapeOf,
  unwrap,
  video_link,
  with_pin,
  type Result,
} from './core'
import type { Song } from './directory'
import { directory, type Env } from './env'
import { Files, type Piece } from './files'
import { Bucket, EventLimits, Keyed } from './limits'
import { metadata, type SearchResult } from './youtube'

const LIMITS = JSON.stringify({ max_voice: 8, max_queue: 100, chat_history: 100, chat_max_chars: 500, search_enabled: true })
const LIMITS_NO_SEARCH = LIMITS.replace('true', 'false')
const MAX_QUEUE = 100
const GRACE_MS = 45_000
const RESERVATION_MS = 60_000
const SESSION_MS = 24 * 3600_000
const COUNTDOWN_MS = 3_000
const AUTH_MS = 10_000
const IDLE_MS = 60_000
const KICK_BAN_MS = 15 * 60_000
const PIN_LOCK_AFTER = 20
const PUSH_EVERY_MS = 10 * 60_000
const PUSH_QUIET_MS = 2 * 60_000
const MAX_FRAME = 64 * 1024
const MAX_TABS = 3
const CHAT_STORED = 2000
const NOBODY = '00000000-0000-0000-0000-000000000000'
const CLOSE = { bad: 4400, unauthorized: 4401, notFound: 4404, full: 4409, left: 4000, kicked: 4003, tabs: 4429 }

interface Session {
  pid: string
  name: string
  creator: boolean
  expires: number
  /** The random name of the browser it joined from. */
  device?: string
}

interface Conn {
  ws: WebSocket
  pid: string
  seen: number
  malformed: number
  queue: Promise<void>
  gone: boolean
}

interface View {
  participants: string[]
  occupancy: number
  connected: number
  max_participants: number
  queue_len: number
  uploads: string[]
  status: string
  waiting: boolean
  position: number
  current_upload: string | null
  title: string | null
}

export interface Subscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export class Room extends DurableObject<Env> {
  private sql = this.ctx.storage.sql
  private rules: Rules | null = null
  private files!: Files
  private loading: Promise<void> | null = null
  private closing = false
  private conns = new Map<string, Conn[]>()
  private budgets = new Map<string, EventLimits>()
  /** Devices of kicked people, not addresses: a whole office may share one. */
  private bans = new Map<string, number>()
  private adds = new Map<string, 'busy' | 'done'>()
  private told = '[]'
  private ticker: ReturnType<typeof setInterval> | null = null
  private ticking = false
  private beat = 0
  private chats = 0
  private ice: { at: number; servers: object[] } | null = null
  private joins = new Keyed(30, 60)
  private settingsCalls = new Keyed(30, 60)
  private searches = new Keyed(15, 60)
  private translations = new Keyed(30, 1800)
  private uploadsBy = new Keyed(10, 3600)
  private pins = new Keyed(10, 300)
  private summaries = new Bucket(200, 20)

  // ------------------------------------------------------------------ storage

  private get(key: string): string | null {
    return this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0]?.value ?? null
  }
  private put(key: string, value: string | number) {
    this.sql.exec('INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value))
  }

  /** Stores a new room. False when the address is taken. */
  create(record: string, pin: string | null, first: string | null): Promise<Result<boolean>> {
    return guard(() => this.setUp(pin ? with_pin(record, pin) : record, first))
  }

  private setUp(record: string, first: string | null): boolean {
    if (this.known()) return false
    this.sql.exec(`CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE sessions (hash TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE chat (at INTEGER NOT NULL, id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE push (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, lang TEXT NOT NULL, at INTEGER NOT NULL);
      ${Files.schema}`)
    this.put('record', record)
    this.put('active', Date.now())
    this.open()
    if (first) this.apply(this.rules!.enqueue(first, true, Date.now()))
    this.ctx.waitUntil(this.plan())
    return true
  }

  /** Asking about a room that never existed must not store anything. */
  private known(): boolean {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").toArray().length > 0
  }

  private open() {
    const record = this.get('record')
    if (!record) throw errors.notFound()
    const slug = (JSON.parse(record) as { slug: string }).slug
    const history = this.sql.exec<{ json: string }>('SELECT json FROM chat ORDER BY at DESC, rowid DESC LIMIT 100').toArray()
    const now = Date.now()
    const rules = new Rules(record, this.env.YOUTUBE_API_KEY ? LIMITS : LIMITS_NO_SEARCH, `[${history.reverse().map((r) => r.json).join(',')}]`, now)
    const saved = this.get('state')
    if (saved) {
      try {
        rules.restore(saved, now)
      } catch {
        console.warn('ignoring unreadable room state')
      }
    }
    this.files = new Files(this.sql, this.env, slug)
    this.rules = rules
  }

  private async load(): Promise<Rules> {
    if (this.closing) throw errors.notFound()
    if (!this.rules) {
      if (!this.known()) throw errors.notFound()
      // Its alarm may still be on the way.
      if (this.abandoned()) {
        await this.dissolve()
        throw errors.notFound()
      }
      this.open()
      this.loading = this.files.reopen().catch(() => undefined)
    }
    if (this.loading) {
      await this.loading
      this.loading = null
    }
    return this.rules!
  }

  private view(): View {
    return JSON.parse(this.rules!.view(Date.now())) as View
  }

  /** The next time this object must wake up although nobody is here. */
  private async plan() {
    const times = [this.files.nextExpiry()]
    if (!this.permanent()) times.push(this.retention())
    const next = Math.min(...times.filter((t) => t != null))
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 60_000))
    else await this.ctx.storage.deleteAlarm()
  }

  private retention(): number {
    return Number(this.get('active') ?? 0) + Number(this.env.ROOM_RETENTION_HOURS) * 3600_000
  }

  private permanent(): boolean {
    return (JSON.parse(this.get('record')!) as { settings: { permanent?: boolean } }).settings.permanent === true
  }

  /** Nobody is here and nobody was for the retention time. */
  private abandoned(): boolean {
    return !(this.rules && this.view().occupancy) && !this.permanent() && Date.now() >= this.retention()
  }

  /** Deletes the room: its films, chat, queue, sessions and notifications. */
  private async dissolve() {
    this.closing = true
    try {
      if (!this.rules) this.open()
      await this.files.clear()
      if (this.ticker) clearInterval(this.ticker)
      this.ticker = null
      this.rules = null
      this.loading = null
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
    } catch (err) {
      // R2 did not answer: whatever is left goes next time.
      shapeOf(err)
      this.rules = null
      await this.ctx.storage.setAlarm(Date.now() + 10 * 60_000)
    } finally {
      this.closing = false
    }
  }

  async alarm() {
    if (!this.known() || this.closing) return
    if (this.abandoned()) return this.dissolve()
    await this.load()
    const here = this.view()
    await this.files.sweep(new Set(here.occupancy ? here.uploads : []))
    this.sql.exec("DELETE FROM sessions WHERE json_extract(json, '$.expires') < ?", Date.now())
    await this.plan()
  }

  // ------------------------------------------------------------------ frames

  private send(c: Conn, frame: string) {
    try {
      c.ws.send(frame)
    } catch {
      this.drop(c)
    }
  }

  private broadcast(frame: string, except?: string) {
    for (const [pid, list] of this.conns) if (pid !== except) for (const c of [...list]) this.send(c, frame)
  }

  private apply(steps: string) {
    let changed = false
    for (const s of JSON.parse(steps) as { to: string; id?: string; frame: string }[]) {
      if (s.to === 'chat') {
        this.storeChat(s.frame)
        continue
      }
      if (s.to === 'song') {
        this.ctx.waitUntil(directory(this.env).countSong(JSON.parse(s.frame) as Song).catch(() => undefined))
        continue
      }
      if (s.frame.startsWith('{"type":"playback_changed"') || s.frame.startsWith('{"type":"queue_updated"')) changed = true
      if (s.to === 'to') for (const c of [...(this.conns.get(s.id!) ?? [])]) this.send(c, s.frame)
      else this.broadcast(s.frame, s.id)
    }
    if (changed) this.put('state', this.rules!.save(Date.now()))
  }

  private storeChat(json: string) {
    const m = JSON.parse(json) as { id: string; created_at: number }
    this.sql.exec('INSERT INTO chat VALUES (?, ?, ?)', m.created_at, m.id, json)
    if (this.chats++ % 200 === 0) {
      this.sql.exec('DELETE FROM chat WHERE rowid NOT IN (SELECT rowid FROM chat ORDER BY at DESC, rowid DESC LIMIT ?)', CHAT_STORED)
    }
  }

  // ---------------------------------------------------------------- sessions

  private session(token: string): Session & { hash: string } {
    const hash = hash_secret(token)
    const row = this.sql.exec<{ json: string }>('SELECT json FROM sessions WHERE hash = ?', hash).toArray()[0]
    const s = row && (JSON.parse(row.json) as Session)
    if (!s || s.expires < Date.now()) throw errors.unauthorized()
    return { ...s, hash }
  }

  private async auth(token: string): Promise<Session> {
    await this.load()
    return this.session(token)
  }

  private sessions(): (Session & { hash: string })[] {
    return this.sql
      .exec<{ hash: string; json: string }>('SELECT hash, json FROM sessions')
      .toArray()
      .map((r) => ({ ...(JSON.parse(r.json) as Session), hash: r.hash }))
  }

  private revoke(which: (s: Session) => boolean) {
    for (const s of this.sessions()) if (which(s)) this.sql.exec('DELETE FROM sessions WHERE hash = ?', s.hash)
  }

  private banned(device?: string): boolean {
    return !!device && (this.bans.get(device) ?? 0) > Date.now()
  }

  summary(): Promise<Result<object>> {
    return guard(async () => {
      if (!this.summaries.take()) throw errors.limited()
      const rules = await this.load()
      const v = this.view()
      return {
        room: JSON.parse(rules.info()) as object,
        participant_count: v.participants.length,
        is_full: v.occupancy >= v.max_participants,
      }
    })
  }

  join(ip: string, req: { display_name?: unknown; host_key?: unknown; pin?: unknown; device?: unknown }): Promise<Result<object>> {
    return guard(async () => {
      this.joins.check(ip)
      if (typeof req.display_name !== 'string') throw errors.validation('Display name is required')
      const name = display_name(req.display_name)
      const rules = await this.load()
      const creator = typeof req.host_key === 'string' && req.host_key.length <= 200 && rules.is_host_key(req.host_key)
      const device = typeof req.device === 'string' && req.device && req.device.length <= 64 ? req.device : undefined
      if (!creator && this.banned(device)) throw errors.forbidden('The host removed you from this room. Try again later.')
      if (!creator && rules.has_pin()) this.checkPin(rules, ip, req.pin)
      const pid = crypto.randomUUID()
      rules.reserve(pid, name, creator, Date.now())
      const token = new_secret('pts_')
      const session: Session = { pid, name, creator, expires: Date.now() + SESSION_MS, device }
      this.sql.exec('INSERT INTO sessions VALUES (?, ?)', hash_secret(token), JSON.stringify(session))
      this.start()
      return { participant_id: pid, session_token: token, is_creator: creator, room: JSON.parse(rules.info()) as object }
    })
  }

  private checkPin(rules: Rules, ip: string, pin: unknown) {
    if (typeof pin !== 'string' || !pin || pin.length > 16) throw pinError(401, 'pin_required', 'This room needs a PIN')
    this.pins.check(ip)
    const misses = Number(this.get('pin_misses') ?? 0)
    if (misses >= PIN_LOCK_AFTER) {
      throw pinError(403, 'pin_locked', "This room's PIN is locked after too many wrong tries. Ask the host to set a new one.")
    }
    if (!rules.check_pin(pin)) {
      this.put('pin_misses', misses + 1)
      throw pinError(403, 'wrong_pin', 'That PIN is not right')
    }
  }

  settings(ip: string, token: string, change: string): Promise<Result<object>> {
    return guard(async () => {
      this.settingsCalls.check(ip)
      const s = await this.auth(token)
      const rules = this.rules!
      this.apply(rules.update_settings(s.pid, change, Date.now()))
      this.put('record', rules.record())
      if (change.includes('"pin"')) this.put('pin_misses', 0)
      await this.plan()
      return JSON.parse(rules.info()) as object
    })
  }

  // ------------------------------------------------------------- connections

  async fetch(): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    server.accept()
    const refuse = (err: unknown) => {
      const e = shapeOf(err)
      const code =
        e.code === 'room_not_found' ? CLOSE.notFound : e.code === 'room_full' ? CLOSE.full : e.code === 'unauthorized' ? CLOSE.unauthorized : CLOSE.bad
      try {
        server.send(JSON.stringify({ type: 'error', code: e.code, message: e.message }))
        server.close(code, e.code)
      } catch {
        /* gone already */
      }
    }
    const timer = setTimeout(() => refuse(errors.unauthorized()), AUTH_MS)
    let conn: Conn | null = null
    let first = true
    server.addEventListener('message', (e) => {
      if (first) {
        first = false
        clearTimeout(timer)
        this.attach(server, e.data).then((c) => (conn = c), refuse)
      } else if (conn && !conn.gone) {
        const c = conn
        c.seen = Date.now()
        c.queue = c.queue.then(() => this.receive(c, e.data))
      }
    })
    const over = () => {
      clearTimeout(timer)
      if (conn) this.drop(conn)
      else first = false
    }
    server.addEventListener('close', () => {
      over()
      try {
        server.close()
      } catch {
        /* closed */
      }
    })
    server.addEventListener('error', over)
    return new Response(null, { status: 101, webSocket: client })
  }

  private async attach(ws: WebSocket, data: string | ArrayBuffer): Promise<Conn> {
    let token: unknown
    try {
      const m = JSON.parse(String(data)) as { type?: string; token?: unknown }
      if (m.type === 'auth') token = m.token
    } catch {
      /* not JSON */
    }
    if (typeof token !== 'string' || token.length > 200) throw errors.unauthorized()
    const rules = await this.load()
    this.session(token)
    const ice = await this.iceServers()
    // Nothing waits from here on. A kick may have ended the session meanwhile.
    const s = this.session(token)
    const now = Date.now()
    if (!s.creator && this.banned(s.device) && !this.view().participants.includes(s.pid)) throw errors.unauthorized()
    if (ws.readyState !== WebSocket.OPEN) throw errors.unauthorized()
    if (!rules.is_member(s.pid)) rules.reserve(s.pid, s.name, s.creator, now)
    const quiet = this.view().connected === 0
    const steps = rules.connect(s.pid, now)
    if (quiet && steps.includes('participant_joined')) this.maybeNotify(s.name)
    const c: Conn = { ws, pid: s.pid, seen: now, malformed: 0, queue: Promise.resolve(), gone: false }
    this.send(c, rules.snapshot(s.pid, JSON.stringify(ice), Number(this.env.UPLOAD_TTL_HOURS), Number(this.env.ROOM_RETENTION_HOURS), now))
    if (this.told !== '[]') this.send(c, `{"type":"upload_progress","uploads":${this.told}}`)
    const list = this.conns.get(s.pid) ?? []
    list.push(c)
    this.conns.set(s.pid, list)
    this.apply(steps)
    // At the cap the oldest goes: on a phone it is usually a dead socket.
    while (list.length > MAX_TABS) this.drop(list[0]!, CLOSE.tabs)
    this.start()
    return c
  }

  /** Ends one connection; the person stays for the grace window. */
  private drop(c: Conn, code?: number) {
    if (c.gone) return
    c.gone = true
    const list = this.conns.get(c.pid)?.filter((x) => x !== c) ?? []
    if (list.length) this.conns.set(c.pid, list)
    else this.conns.delete(c.pid)
    if (code) this.close(c, code)
    if (this.rules) this.apply(this.rules.disconnect(c.pid, Date.now()))
  }

  private close(c: Conn, code: number) {
    c.gone = true
    try {
      c.ws.close(code)
    } catch {
      /* closed */
    }
  }

  /** Closes every tab of someone the rules already removed. */
  private closeAll(pid: string, code: number, frame?: string) {
    const list = this.conns.get(pid) ?? []
    this.conns.delete(pid)
    for (const c of list) {
      if (frame) this.send(c, frame)
      this.close(c, code)
    }
  }

  private budget(pid: string): EventLimits {
    let b = this.budgets.get(pid)
    if (!b) this.budgets.set(pid, (b = new EventLimits()))
    return b
  }

  private fail(c: Conn, err: unknown, nonce?: unknown) {
    const { code, message } = shapeOf(err)
    this.send(c, JSON.stringify({ type: 'error', code, message, ...(typeof nonce === 'string' ? { nonce } : {}) }))
  }

  private async receive(c: Conn, data: string | ArrayBuffer): Promise<void> {
    if (c.gone || !this.rules) return
    if (typeof data !== 'string') return
    if (data.length > MAX_FRAME) return this.drop(c, CLOSE.bad)
    const kind = event_kind(data)
    if (!kind) {
      this.fail(c, errors.validation('Malformed event'))
      if (++c.malformed > 20) this.drop(c, CLOSE.bad)
      return
    }
    const ev = JSON.parse(data) as Record<string, unknown>
    if (!this.budget(c.pid).allow(kind)) return this.fail(c, errors.limited(), ev.nonce)
    const now = Date.now()
    try {
      switch (kind) {
        case 'auth':
          return
        case 'ping':
          return this.send(c, JSON.stringify({ type: 'pong', t: ev.t, server_time: now }))
        case 'leave':
          this.apply(this.rules.leave(c.pid))
          this.closeAll(c.pid, CLOSE.left)
          this.revoke((s) => s.pid === c.pid)
          return
        case 'kick':
          return this.kick(c.pid, String(ev.participant_id))
        case 'start_countdown': {
          const [steps, version] = this.rules.start_countdown(c.pid, now) as [string, number]
          this.apply(steps)
          setTimeout(() => this.rules && this.apply(this.rules.finish_countdown(version, Date.now())), COUNTDOWN_MS)
          return
        }
        case 'queue_add':
        case 'queue_add_playlist':
        case 'queue_add_upload':
          return await this.queueAdd(c.pid, kind, ev)
        default: {
          const current = kind === 'playback_control' ? this.view().current_upload : null
          this.apply(this.rules.handle(c.pid, data, current ? this.files.playable(current) : undefined, now))
        }
      }
    } catch (err) {
      this.fail(c, err, ev.nonce)
    }
  }

  private kick(actor: string, target: string) {
    this.apply(this.rules!.kick(actor, target))
    const devices = new Set(this.sessions().filter((s) => s.pid === target && s.device).map((s) => s.device!))
    const here = new Set(this.view().participants)
    // Spare sessions of the same device go too, but not tabs in the room as someone else.
    this.revoke((s) => s.pid === target || (!!s.device && devices.has(s.device) && !s.creator && !here.has(s.pid)))
    for (const device of devices) this.bans.set(device, Date.now() + KICK_BAN_MS)
    this.closeAll(target, CLOSE.kicked, JSON.stringify({ type: 'error', code: 'kicked', message: 'The host removed you from this room' }))
  }

  // ------------------------------------------------------------------- queue

  private async queueAdd(pid: string, kind: string, ev: Record<string, unknown>) {
    const rules = this.rules!
    const nonce = typeof ev.nonce === 'string' && ev.nonce.length <= 64 ? ev.nonce : undefined
    const key = nonce && `${pid} ${nonce}`
    const seen = key && this.adds.get(key)
    if (seen === 'busy') return
    if (seen === 'done') return this.apply(rules.queue_again(pid, nonce))
    rules.can_add(pid)
    if (key) {
      if (this.adds.size >= 256) this.adds.delete(this.adds.keys().next().value!)
      this.adds.set(key, 'busy')
    }
    try {
      const by = { added_by: pid, added_by_name: rules.name_of(pid) }
      let items: object[]
      if (kind === 'queue_add_upload') {
        items = [this.uploadItem(String(ev.upload_id), by)]
      } else if (kind === 'queue_add') {
        items = [await videoItem(String(ev.url), by)]
      } else {
        const list = playlist_link(String(ev.url))
        const room = Math.min(50, Math.max(0, MAX_QUEUE - this.view().queue_len) + 1)
        const videos = unwrap(await directory(this.env).playlist(list, room))
        if (!videos.length) throw errors.video('That playlist has no videos that can play here')
        items = videos.map((v) => ({
          id: crypto.randomUUID(),
          video_id: v.video_id,
          title: v.title,
          author: v.channel || null,
          thumbnail_url: `https://i.ytimg.com/vi/${v.video_id}/mqdefault.jpg`,
          start: null,
          ...by,
        }))
      }
      this.apply(rules.queue_add(pid, JSON.stringify(items), nonce, Date.now()))
      if (key) this.adds.set(key, 'done')
      if (kind === 'queue_add_upload') this.follow()
    } catch (err) {
      if (key) this.adds.delete(key)
      throw err
    }
  }

  private uploadItem(id: string, by: { added_by: string; added_by_name: string }) {
    return { id: crypto.randomUUID(), author: null, thumbnail_url: '', start: null, ...this.files.watchable(id), ...by }
  }

  search(token: string, q: string): Promise<Result<SearchResult[]>> {
    return guard(async () => {
      const s = await this.auth(token)
      this.searches.check(s.pid)
      const { settings } = JSON.parse((await this.load()).info()) as { settings: { mode?: string } }
      return unwrap(await directory(this.env).search(search_query(q), settings.mode === 'music'))
    })
  }

  /** The songs all rooms choose most. */
  songs(token: string): Promise<Result<Song[]>> {
    return guard(async () => {
      await this.auth(token)
      return directory(this.env).topSongs()
    })
  }

  /** The lyrics of a song in another language, line by line. */
  translation(token: string, song: number, lang: string): Promise<Result<string[][]>> {
    return guard(async () => {
      this.translations.check((await this.auth(token)).pid)
      return unwrap(await directory(this.env).translation(song, lang))
    })
  }

  // ----------------------------------------------------------------- uploads

  uploadCreate(ip: string, token: string, req: object): Promise<Result<object>> {
    return guard(async () => {
      const s = await this.auth(token)
      this.rules!.can_add(s.pid)
      this.uploadsBy.check(s.pid)
      const made = await this.files.create(s.pid, ip, req)
      this.start()
      await this.plan()
      return made
    })
  }

  chunkExpect(token: string, id: string, at: number, len: number): Promise<Result<{ key: string } | { reply: object }>> {
    return guard(async () => this.files.expect((await this.auth(token)).pid, id, at, len))
  }

  chunkArrived(token: string, id: string, piece: Piece): Promise<Result<object>> {
    return guard(async () => {
      const s = await this.auth(token)
      const reply = await this.files.arrived(s.pid, id, piece)
      this.start()
      this.follow()
      if ((reply as { done: boolean }).done) await this.plan()
      return reply
    })
  }

  uploadCancel(token: string, id: string): Promise<Result<true>> {
    return guard(async () => {
      const s = await this.auth(token)
      await this.cancel(s.pid, id)
      return true as const
    })
  }

  private async cancel(pid: string, id: string) {
    if (await this.files.cancel(pid, id, this.view().uploads)) this.apply(this.rules!.drop_upload(id, Date.now()))
  }

  uploadStatus(token: string, id: string): Promise<Result<object>> {
    return guard(async () => {
      await this.auth(token)
      if (!this.files.finished(id)) throw errors.video('That upload is not finished or has expired')
      return { state: 'done' }
    })
  }

  uploadMerge(token: string, req: Record<string, unknown>): Promise<Result<{ id: string }>> {
    return guard(async () => {
      const s = await this.auth(token)
      this.rules!.can_add(s.pid)
      return this.files.addSubtitles(s.pid, req)
    })
  }

  async media(id: string, ext: string) {
    try {
      await this.load()
    } catch {
      return null
    }
    return this.files.view(id, ext)
  }

  async mediaMore(id: string, pos: number) {
    return this.rules ? this.files.more(id, pos) : null
  }

  /** Tells people how far uploads are, and holds or continues the film. */
  private follow() {
    const v = this.view()
    const told = JSON.stringify(this.files.views(v.uploads))
    if (told !== this.told) {
      this.told = told
      this.broadcast(`{"type":"upload_progress","uploads":${told}}`)
    }
    const id = v.current_upload
    if (!id || !(v.status === 'playing' || v.waiting)) return
    const playable = this.files.playable(id)
    if (playable == null && v.waiting && !this.files.exists(id)) this.apply(this.rules!.drop_upload(id, Date.now()))
    else this.apply(this.rules!.follow_upload(playable, Date.now()))
  }

  // ------------------------------------------------------------------- clock

  /** Ticks every second while someone is here or something is arriving. */
  private start() {
    this.ticker ??= setInterval(() => void this.tick(), 1000)
  }

  private async tick() {
    if (this.ticking || !this.rules) return
    this.ticking = true
    try {
      const now = Date.now()
      this.apply(this.rules.sweep(now, GRACE_MS, RESERVATION_MS))
      for (const [id, owner] of this.files.quiet()) if (!this.rules.is_member(owner)) await this.cancel(owner, id)
      this.follow()
      for (const list of [...this.conns.values()]) for (const c of [...list]) if (now - c.seen > IDLE_MS) this.drop(c, 1001)
      if (this.beat++ % 60 === 0) {
        if (this.conns.size) this.put('active', now)
        for (const pid of this.budgets.keys()) if (!this.rules.is_member(pid)) this.budgets.delete(pid)
        for (const [device, until] of this.bans) if (until < now) this.bans.delete(device)
      }
      if (!this.view().occupancy && !this.files.hasPending()) {
        clearInterval(this.ticker!)
        this.ticker = null
        this.beat = 0
        this.put('state', this.rules.save(now))
        // The wait counts from when the last person left.
        this.put('active', now)
        await this.plan()
      }
    } catch (err) {
      shapeOf(err)
    } finally {
      this.ticking = false
    }
  }

  // ------------------------------------------------------------------- calls

  private async iceServers(): Promise<object[]> {
    const list = (s?: string) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    const e = this.env
    const out: object[] = [{ urls: e.STUN_URLS ? list(e.STUN_URLS) : ['stun:stun.l.google.com:19302'] }]
    if (e.CLOUDFLARE_TURN_KEY_ID && e.CLOUDFLARE_TURN_API_TOKEN) {
      if (!this.ice || Date.now() - this.ice.at > 3 * 3600_000) {
        const servers = await turn(e.CLOUDFLARE_TURN_KEY_ID, e.CLOUDFLARE_TURN_API_TOKEN)
        if (servers) this.ice = { at: Date.now(), servers }
      }
      out.push(...(this.ice?.servers ?? []))
    } else if (list(e.TURN_URLS).length && e.TURN_USERNAME && e.TURN_CREDENTIAL) {
      out.push({ urls: list(e.TURN_URLS), username: e.TURN_USERNAME, credential: e.TURN_CREDENTIAL })
    }
    return out
  }

  // ----------------------------------------------------------- notifications

  subscribe(ip: string, token: string, sub: Subscription, lang: string): Promise<Result<true>> {
    return guard(async () => {
      this.joins.check(ip)
      await this.auth(token)
      const json = JSON.stringify({ endpoint: sub?.endpoint, keys: { p256dh: sub?.keys?.p256dh, auth: sub?.keys?.auth } })
      check_subscription(json)
      this.sql.exec(
        'INSERT INTO push VALUES (?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET json = excluded.json, lang = excluded.lang',
        sub.endpoint,
        json,
        lang === 'id' || lang === 'zh' ? lang : 'en',
        Date.now(),
      )
      // A Worker request may call at most 50 addresses on the free plan.
      this.sql.exec('DELETE FROM push WHERE endpoint NOT IN (SELECT endpoint FROM push ORDER BY at DESC LIMIT 40)')
      return true as const
    })
  }

  unsubscribe(token: string, endpoint: string): Promise<Result<true>> {
    return guard(async () => {
      await this.auth(token)
      this.sql.exec('DELETE FROM push WHERE endpoint = ?', endpoint)
      return true as const
    })
  }

  /** One notice per 10 minutes, and none when people were just here. */
  private maybeNotify(who: string) {
    const now = Date.now()
    if (now - Number(this.get('active') ?? 0) < PUSH_QUIET_MS || now - Number(this.get('pushed') ?? 0) < PUSH_EVERY_MS) return
    this.put('pushed', now)
    this.ctx.waitUntil(this.notify(who).catch((err) => void shapeOf(err)))
  }

  private async notify(who: string) {
    const subs = this.sql.exec<{ endpoint: string; json: string; lang: string }>('SELECT endpoint, json, lang FROM push').toArray()
    if (!subs.length) return
    const { slug, name } = JSON.parse(this.rules!.info()) as { slug: string; name: string }
    const playing = this.view().title?.split('|')[0]?.trim()
    const key = (await directory(this.env).pushKeys())[0]!
    await Promise.all(
      subs.map(async ({ endpoint, json, lang }) => {
        const notice = { title: name, body: started(who, playing, lang), url: `/r/${slug}`, tag: `room-${slug}` }
        const m = new PushMessage(key, 'mailto:push@example.org', json, JSON.stringify(notice))
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: m.authorization(),
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: '21600',
              Urgency: 'normal',
              Topic: notice.tag,
            },
            body: m.body(),
            signal: AbortSignal.timeout(8000),
          })
          if (res.status === 404 || res.status === 410) this.sql.exec('DELETE FROM push WHERE endpoint = ?', endpoint)
        } catch {
          /* The address is a secret of that browser: it is not logged. */
        } finally {
          m.free()
        }
      }),
    )
  }

  // ----------------------------------------------------------- developer API

  apiStatus(keyId: string): Promise<Result<object>> {
    return guard(async () => {
      const rules = await this.load()
      // The same answer as a missing room: others' rooms are not revealed.
      if ((JSON.parse(rules.record()) as { api_key_id: string | null }).api_key_id !== keyId) throw errors.notFound()
      return JSON.parse(rules.api_status(Date.now())) as object
    })
  }

  apiEnqueue(keyId: string, urls: string[], playNow: boolean): Promise<Result<object>> {
    return guard(async () => {
      unwrap(await this.apiStatus(keyId))
      const items: object[] = []
      for (const url of urls) items.push(await videoItem(url, { added_by: NOBODY, added_by_name: 'API' }))
      items.forEach((item, i) => this.apply(this.rules!.enqueue(JSON.stringify(item), playNow && i === 0, Date.now())))
      return unwrap(await this.apiStatus(keyId))
    })
  }
}

const pinError = (status: number, code: string, message: string) => new AppError(status, code, message)

export async function videoItem(url: string, by: { added_by: string; added_by_name: string }): Promise<object> {
  const [id, start] = video_link(url) as [string, number | undefined]
  return { id: crypto.randomUUID(), video_id: id, start: start ?? null, ...(await metadata(id)), ...by }
}

/** Short-lived relay credentials from Cloudflare Realtime. */
async function turn(id: string, token: string): Promise<object[] | null> {
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{"ttl":21600}',
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) return null
    const { iceServers } = (await res.json()) as { iceServers: { urls: string[]; username?: string; credential?: string }[] }
    return iceServers
      .filter((s) => s.username && s.credential)
      .map((s) => ({ ...s, urls: s.urls.filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length)
  } catch {
    return null
  }
}

function started(who: string, playing: string | undefined, lang: string): string {
  if (lang === 'id') return playing ? `${who} sedang nonton ${playing}. Ketuk untuk gabung.` : `${who} mulai nonton bareng. Ketuk untuk gabung.`
  if (lang === 'zh') return playing ? `${who} 正在看《${playing}》。点按加入。` : `${who} 开了一场一起看。点按加入。`
  return playing ? `${who} is watching ${playing}. Tap to join.` : `${who} started a watch party. Tap to join.`
}
