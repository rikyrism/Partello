// Music for your other Workers: search, popular songs, timed lyrics,
// translations and call servers. Only a service binding in the same Cloudflare
// account can reach it, never the internet: API keys are free for everyone,
// and these share one daily allowance.
//
//   "services": [{ "binding": "PARTELLO", "service": "partello", "entrypoint": "Music" }]
import { WorkerEntrypoint } from 'cloudflare:workers'
import { errors, search_query, shapeOf, unwrap } from './core'
import { directory, type Env } from './env'
import { iceServers } from './ice'
import { bestMatch, linesOf, songOf, type LyricsMatch, type Song } from '../../web/src/features/music/song.ts'

async function ask(params: Record<string, string>): Promise<LyricsMatch[]> {
  const res = await fetch(`https://lrclib.net/api/search?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': 'Partello' },
    signal: AbortSignal.timeout(10_000),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 86_400, '400-599': 0 } },
  })
  if (!res.ok) throw errors.unavailable('Lyrics are not available right now')
  const list: unknown = await res.json()
  const whole = (m: Partial<LyricsMatch> | null) =>
    typeof m?.id === 'number' && typeof m.trackName === 'string' && typeof m.artistName === 'string' && typeof m.duration === 'number'
  return Array.isArray(list) ? (list as LyricsMatch[]).filter(whole) : []
}

/** The same choice as the web app's: first by name and artist, then by words. */
async function lyrics(song: Song, duration: number | null) {
  if (!song.title) return null
  let match = bestMatch(await ask({ track_name: song.title, ...(song.artist ? { artist_name: song.artist } : {}) }), song, duration)
  match ??= bestMatch(await ask({ q: `${song.title} ${song.artist}`.trim() }), song, duration)
  const lines = match ? linesOf(match) : []
  return lines.some((l) => l.text) ? { id: match!.id, lines, length: match!.duration } : null
}

export class Music extends WorkerEntrypoint<Env> {
  async fetch(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url)
      const q = (name: string) => url.searchParams.get(name) ?? ''
      switch (url.pathname) {
        case '/search':
          return Response.json({ results: unwrap(await directory(this.env).search(search_query(q('q')), true)) })
        case '/songs':
          return Response.json({ songs: await directory(this.env).topSongs() })
        case '/lyrics': {
          const song = songOf({ title: q('title').slice(0, 300), author: q('author').slice(0, 200) })
          return Response.json({ song, lyrics: await lyrics(song, Number(q('duration')) || null) })
        }
        case '/translation': {
          const lines = unwrap(await directory(this.env).translation('service', Number(q('song')), q('lang')))
          return Response.json({ lines: lines ?? [], same: lines?.length === 0 })
        }
        case '/ice':
          return Response.json({ ice_servers: await iceServers(this.env) })
      }
      throw errors.notFound()
    } catch (err) {
      const { status, code, message } = shapeOf(err)
      return Response.json({ error: { code, message } }, { status })
    }
  }
}
