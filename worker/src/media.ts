// Serves uploaded films, joined from their pieces, with ranges for seeking.
// A film that is still arriving is served as if it were complete: the answer
// waits for more bytes, which players take for a slow server.
import type { Env } from './env'
import { roomOf } from './env'
import type { Piece } from './files'

const WAIT_MAX = 300_000

/** `[first, last]`, null for the whole file, or false when impossible. */
export function parseRange(header: string | null, size: number): [number, number] | null | false {
  const m = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec(header ?? '')
  if (!m) return header?.startsWith('bytes=') && !header.includes(',') ? false : null
  const [, from, to] = m
  if (!from && !to) return false
  const range: [number, number] = from
    ? [Number(from), to ? Math.min(Number(to), size - 1) : size - 1]
    : [Math.max(0, size - Number(to)), size - 1]
  if (!from && Number(to) === 0) return false
  return range[0] <= range[1] ? range : false
}

export async function media(req: Request, env: Env, ctx: ExecutionContext, slug: string, id: string, ext: string): Promise<Response> {
  const room = roomOf(env, slug)
  const film = await room.media(id, ext)
  if (!film) return new Response(null, { status: 404 })
  const headers = new Headers({ 'Cache-Control': 'private, max-age=86400' })
  if ('vtt' in film) {
    const obj = await env.MEDIA.get(film.vtt)
    if (!obj) return new Response(null, { status: 404 })
    headers.set('Content-Type', 'text/vtt; charset=utf-8')
    return new Response(obj.body, { headers })
  }
  const { size } = film
  headers.set('Content-Type', film.type)
  headers.set('Accept-Ranges', 'bytes')
  const range = parseRange(req.headers.get('Range'), size)
  if (range === false) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  const [first, last] = range ?? [0, size - 1]
  if (range) headers.set('Content-Range', `bytes ${first}-${last}/${size}`)
  const status = range ? 206 : 200
  if (req.method === 'HEAD') {
    headers.set('Content-Length', String(last + 1 - first))
    return new Response(null, { status, headers })
  }
  const { readable, writable } = new FixedLengthStream(last + 1 - first)
  const more = async (pos: number) => (film.done ? null : await room.mediaMore(id, pos))
  ctx.waitUntil(pump(env, film.pieces, more, first, last + 1, writable).catch((err) => writable.abort(err).catch(() => undefined)))
  return new Response(readable, { status, headers })
}

async function pump(
  env: Env,
  pieces: Piece[],
  more: (pos: number) => Promise<Piece[] | null>,
  pos: number,
  end: number,
  out: WritableStream,
) {
  let list = pieces
  let waited = Date.now()
  while (pos < end) {
    const p = list.find((x) => pos >= x.at && pos < x.at + x.len)
    if (!p) {
      const next = await more(pos)
      if (!next || Date.now() - waited > WAIT_MAX) throw new Error('the upload stopped')
      list = next
      continue
    }
    const length = Math.min(end, p.at + p.len) - pos
    const obj = await env.MEDIA.get(p.key, { range: { offset: pos - p.at, length } })
    if (!obj) throw new Error('a piece is gone')
    // Piped by the runtime itself, so a film costs next to no CPU time.
    await obj.body.pipeTo(out, { preventClose: true })
    pos += length
    waited = Date.now()
  }
  await out.close()
}
