// Partello on Cloudflare Workers: routes of the web app and the developer API.
import { AppError, clean_label, display_name, errors, new_room, shapeOf, unwrap, valid_slug } from './core'
import { directory, roomOf, type Env } from './env'
import { media } from './media'
import { videoItem, type Subscription } from './room'

export { Directory } from './directory'
export { Music } from './music'
export { Room } from './room'

const MAX_PARTICIPANTS = 16
const BODY_LIMIT = 16 * 1024
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

const failed = (err: unknown) => {
  const { status, code, message } = shapeOf(err)
  return json({ error: { code, message } }, status)
}

/** The caller's address; IPv6 as its /64, since one home usually has a whole one. */
function address(req: Request): string {
  const ip = req.headers.get('CF-Connecting-IP') ?? '127.0.0.1'
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.toLowerCase().split('::')
  const a = head.split(':').filter(Boolean)
  const b = tail?.split(':').filter(Boolean) ?? []
  const full = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b]
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')
}

function bearer(req: Request): string {
  const t = /^Bearer (.+)$/.exec(req.headers.get('Authorization') ?? '')?.[1]?.trim()
  if (!t || t.length > 200) throw errors.unauthorized()
  return t
}

async function body(req: Request, optional = false): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('Content-Length') ?? 0) > BODY_LIMIT) throw errors.validation('That request is too big', 413)
  const text = await req.text()
  if (!text && optional) return {}
  if (text.length > BODY_LIMIT) throw errors.validation('That request is too big', 413)
  if (!(req.headers.get('Content-Type') ?? '').includes('json')) throw errors.validation('Send JSON', 415)
  try {
    const v = JSON.parse(text) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch {
    /* below */
  }
  throw errors.validation('That is not valid JSON', 400)
}

const text = (v: unknown, field: string): string => {
  if (typeof v !== 'string') throw errors.validation(`${field} is required`)
  return v
}

async function makeRoom(env: Env, name: string, req: Record<string, unknown>, keyId: string | null, item: object | null) {
  const pin = typeof req.pin === 'string' && req.pin ? req.pin : undefined
  const { record, host_key, info } = JSON.parse(
    new_room(name, JSON.stringify(req.settings ?? {}), keyId ?? undefined, MAX_PARTICIPANTS, Date.now()),
  ) as { record: { slug: string }; host_key: string; info: { slug: string; has_password: boolean } }
  const room = roomOf(env, info.slug)
  // The room hashes the PIN: a Worker request has too little CPU time for it.
  if (!unwrap(await room.create(JSON.stringify(record), pin ?? null, item && JSON.stringify(item)))) throw new Error('address taken')
  return { host_key, room: { ...info, has_password: !!pin } }
}

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const path = url.pathname.slice('/api'.length)
  const at = `${req.method} ${path}`
  let m: RegExpExecArray | null

  if (path.startsWith('/v1/')) return developer(req, env, url, path.slice(3))

  if ((m = new RegExp(`^/media/([A-Za-z0-9]{12})/(${UUID})\\.([a-z0-9.]{3,5})$`).exec(path))) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405 })
    return valid_slug(m[1]!) ? media(req, env, ctx, m[1]!, m[2]!, m[3]!) : new Response(null, { status: 404 })
  }

  if (at === 'POST /rooms') {
    const b = await body(req)
    if (!(await directory(env).mayCreateRoom(address(req)))) throw errors.limited()
    const who = display_name(text(b.display_name, 'Display name'))
    const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : `${[...who].slice(0, 53).join('')}'s room`
    // Checked first, so a bad link leaves no room behind.
    const item = b.video_url ? await videoItem(text(b.video_url, 'Video'), { added_by: '00000000-0000-0000-0000-000000000000', added_by_name: who }) : null
    const made = await makeRoom(env, name, b, null, item)
    return json({ ...made, invite_url: `${url.origin}/r/${made.room.slug}` }, 201)
  }
  if (at === 'GET /trending') {
    const list = await directory(env).trending()
    // The first list is still being made: ask again on the next visit.
    const empty = list.includes('"fetched_at":0,')
    return new Response(list, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': empty ? 'no-store' : 'public, max-age=900' },
    })
  }
  if (at === 'GET /push/key') return json({ public_key: (await directory(env).pushKeys())[1] })
  if (at === 'GET /openapi.yaml') {
    const res = await env.ASSETS.fetch(new URL('/openapi.yaml', url))
    return new Response(res.body, { headers: { 'Content-Type': 'application/yaml' } })
  }

  m = /^\/rooms\/([A-Za-z0-9]+)(\/.*)?$/.exec(path)
  if (!m) return new Response(null, { status: 404 })
  const slug = m[1]!
  if (!valid_slug(slug)) throw errors.notFound()
  const room = roomOf(env, slug)
  const rest = `${req.method} ${m[2] ?? '/'}`
  switch (rest) {
    case 'GET /':
      return json(unwrap(await room.summary()))
    case 'GET /ws': {
      if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 })
      // Browsers always send Origin: other sites may not use a visitor's session.
      const origin = req.headers.get('Origin')
      if (origin && origin !== url.origin) return new Response(null, { status: 403 })
      return room.fetch(req)
    }
    case 'POST /join':
      return json(unwrap(await room.join(address(req), await body(req))))
    case 'PATCH /settings': {
      const token = bearer(req)
      return json(unwrap(await room.settings(address(req), token, JSON.stringify(await body(req)))))
    }
    case 'GET /songs':
      return json({ songs: unwrap(await room.songs(bearer(req))) })
    case 'GET /search':
      return json({ results: unwrap(await room.search(bearer(req), url.searchParams.get('q') ?? '')) })
    case 'GET /translation':
      return json(await translation(req, env, room, url))
    case 'POST /push': {
      const b = await body(req)
      unwrap(await room.subscribe(address(req), bearer(req), b.subscription as Subscription, String(b.lang ?? '')))
      return new Response(null, { status: 204 })
    }
    case 'DELETE /push':
      unwrap(await room.unsubscribe(bearer(req), text((await body(req)).endpoint, 'Endpoint')))
      return new Response(null, { status: 204 })
    case 'POST /uploads':
      return json(unwrap(await room.uploadCreate(address(req), bearer(req), await body(req))), 201)
    case 'POST /uploads/merge':
      return json(unwrap(await room.uploadMerge(bearer(req), await body(req))), 202)
  }
  const id = new RegExp(`^/uploads/(${UUID})$`).exec(m[2] ?? '')?.[1]
  if (id && req.method === 'GET') return json(unwrap(await room.uploadStatus(bearer(req), id)))
  if (id && req.method === 'DELETE') {
    unwrap(await room.uploadCancel(bearer(req), id))
    return new Response(null, { status: 204 })
  }
  if (id && req.method === 'PUT') {
    const stored = piece(req, env, slug, id, Number(url.searchParams.get('offset') ?? NaN))
    // Goes on when the browser hangs up, so a piece of a cancelled upload is deleted too.
    ctx.waitUntil(stored.catch(() => undefined))
    return json(await stored)
  }
  return new Response(null, { status: 404 })
}

/**
 * The lyrics of a song in another language, line by line. `same` says the song
 * is in it already. A room in use keeps the code it started with, so it is only
 * asked what older ones know too: whether this is somebody in the room.
 */
async function translation(req: Request, env: Env, room: ReturnType<typeof roomOf>, url: URL): Promise<object> {
  const token = bearer(req)
  unwrap(await room.songs(token))
  const lines = unwrap(await directory(env).translation(token, Number(url.searchParams.get('song')), url.searchParams.get('lang') ?? ''))
  return { lines: lines ?? [], same: lines?.length === 0 }
}

/** One piece of a file goes straight to R2; the room only hears about it. */
async function piece(req: Request, env: Env, slug: string, id: string, at: number): Promise<object> {
  const token = bearer(req)
  const room = roomOf(env, slug)
  const len = Number(req.headers.get('Content-Length') ?? NaN)
  if (!Number.isSafeInteger(at) || at < 0) throw errors.validation('Say at which offset the chunk starts')
  if (!Number.isSafeInteger(len) || !req.body) throw errors.validation('Say how long the chunk is', 411)
  const expected = unwrap(await room.chunkExpect(token, id, at, len))
  if ('reply' in expected) return expected.reply
  const { key } = expected
  try {
    await env.MEDIA.put(key, req.body)
  } catch (err) {
    console.warn('a piece did not arrive', err instanceof Error ? err.message : '')
    throw errors.unavailable('The connection stalled; send that piece again')
  }
  const done = await room.chunkArrived(token, id, { at, len, key })
  if ('err' in done) await env.MEDIA.delete(key)
  return unwrap(done)
}

async function developer(req: Request, env: Env, url: URL, path: string): Promise<Response> {
  const at = `${req.method} ${path}`
  if (at === 'POST /keys') {
    const b = await body(req)
    return json(unwrap(await directory(env).newKey(address(req), clean_label(text(b.label, 'Label')))), 201)
  }
  const m = /^\/rooms(?:\/([A-Za-z0-9]+)(\/play|\/queue)?)?$/.exec(path)
  if (!m) return new Response(null, { status: 404 })
  const key = bearer(req)
  if (!key.startsWith('ptk_')) throw errors.unauthorized()
  const keyId = unwrap(await directory(env).authorize(key))
  if (at === 'POST /rooms') {
    const b = await body(req, true)
    const item = b.video_url ? await videoItem(text(b.video_url, 'Video'), { added_by: '00000000-0000-0000-0000-000000000000', added_by_name: 'API' }) : null
    const made = await makeRoom(env, typeof b.name === 'string' ? b.name : 'Watch party', b, keyId, item)
    const invite_url = `${url.origin}/r/${made.room.slug}`
    return json({ ...made, invite_url, host_url: `${invite_url}#host=${made.host_key}` }, 201)
  }
  const slug = m[1]
  if (!slug || !valid_slug(slug)) throw errors.notFound()
  const room = roomOf(env, slug)
  if (req.method === 'GET' && !m[2]) return json(unwrap(await room.apiStatus(keyId)))
  if (req.method === 'POST' && m[2] === '/play') {
    return json(unwrap(await room.apiEnqueue(keyId, [text((await body(req)).url, 'url')], true)))
  }
  if (req.method === 'POST' && m[2] === '/queue') {
    const { items } = await body(req)
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) throw errors.validation('Send between 1 and 50 items')
    return json(unwrap(await room.apiEnqueue(keyId, items.map((i) => text((i as { url?: unknown } | null)?.url, 'url')), false)))
  }
  return new Response(null, { status: 404 })
}

/** Whether a room link leads to a jam session. The page opens either way. */
async function isMusic(env: Env, slug: string): Promise<boolean> {
  if (!valid_slug(slug)) return false
  try {
    const { room } = unwrap(await roomOf(env, slug).summary()) as { room: { settings: { mode?: string } } }
    return room.settings.mode === 'music'
  } catch {
    return false
  }
}

/** The web app's page. Link previews need full addresses and an invitation. */
async function page(env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(new URL('/', url))
  if (!res.ok) return new Response(null, { status: 404 })
  let html = (await res.text()).replaceAll('__ORIGIN__', url.origin)
  if (url.pathname.startsWith('/r/')) {
    const music = await isMusic(env, url.pathname.split('/')[2] ?? '')
    html = html.replace('og:title" content="Watch together. Wherever."', `og:title" content="You're invited to ${music ? 'a jam session' : 'watch together'}"`)
    if (music) html = html.replace(/(og:description" content=")[^"]*/, '$1Add songs from your phone and follow the lyrics together. No sign-up.')
  }
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } })
}

/**
 * Build files: a name stands for its content, so browsers keep them for good.
 * Not a 404: while a new version is rolled out, this Worker may still be the
 * old one, and a browser that kept that answer would show an empty page.
 */
async function asset(env: Env, req: Request): Promise<Response> {
  const res = await env.ASSETS.fetch(req)
  const out = new Response(res.body, res)
  out.headers.set('Cache-Control', res.ok || res.status === 304 ? 'public, max-age=31536000, immutable' : 'no-store')
  return out
}

function secure(res: Response, url: URL): Response {
  if (res.webSocket) return res
  const out = new Response(res.body, res)
  const h = out.headers
  h.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://www.youtube.com https://s.ytimg.com; " +
      'frame-src https://www.youtube.com https://www.youtube-nocookie.com; ' +
      "img-src 'self' data: blob: https://i.ytimg.com; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
      `connect-src 'self' https://lrclib.net ${url.origin.replace(/^http/, 'ws')}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
  )
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  h.set(
    'Permissions-Policy',
    'camera=(self), microphone=(self), autoplay=(self "https://www.youtube.com"), fullscreen=(self "https://www.youtube.com")',
  )
  return out
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url)
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      // Calls and notifications only work over HTTPS.
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    try {
      if (url.pathname.startsWith('/api/')) return secure(await api(req, env, ctx, url), url)
      if (url.pathname === '/healthz' || url.pathname === '/readyz') return json({ status: 'ok' })
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405 })
      if (url.pathname.startsWith('/assets/')) return await asset(env, req)
      if (/\.[a-z0-9]+$/i.test(url.pathname)) return await env.ASSETS.fetch(req)
      return secure(await page(env, url), url)
    } catch (err) {
      if (!(err instanceof AppError) && typeof err !== 'string') console.error(req.method, 'request failed')
      return secure(failed(err), url)
    }
  },
  async scheduled(_event, env) {
    await directory(env).daily()
  },
} satisfies ExportedHandler<Env>
