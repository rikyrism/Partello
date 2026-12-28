// Calls to YouTube. Reading the answers is shared with the Rust server.
import { AppError, errors, youtube_answer } from './core'

const API = 'https://www.googleapis.com/youtube/v3/'

export interface VideoMeta {
  title: string
  author: string | null
  thumbnail_url: string
}

const clean = (s: string, max: number) => [...s.replace(/\p{Cc}/gu, '')].slice(0, max).join('')

/** Title and picture; throws only when YouTube says the video cannot play here. */
export async function metadata(id: string): Promise<VideoMeta> {
  const fallback = { title: 'YouTube video', author: null, thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }
  const url = new URL('https://www.youtube.com/oembed')
  url.searchParams.set('url', `https://www.youtube.com/watch?v=${id}`)
  url.searchParams.set('format', 'json')
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'Partello/0.1 (+watch party)' } })
  } catch {
    return fallback
  }
  if (res.status === 401 || res.status === 403) throw errors.video("The owner of this video doesn't allow playing it on other sites")
  if (res.status === 404 || res.status === 400) throw errors.video("This video is private, removed, or doesn't exist")
  if (!res.ok) return fallback
  const o = (await res.json().catch(() => null)) as { title?: unknown; author_name?: unknown; thumbnail_url?: unknown } | null
  if (typeof o?.title !== 'string') return fallback
  const thumb = typeof o.thumbnail_url === 'string' && o.thumbnail_url.startsWith('https://i.ytimg.com/') ? o.thumbnail_url : null
  return {
    title: clean(o.title, 200),
    author: typeof o.author_name === 'string' ? clean(o.author_name, 100) : null,
    thumbnail_url: thumb ?? fallback.thumbnail_url,
  }
}

/** One Data API call. The address carries the key, so it is never logged. */
async function call(key: string, path: string, params: Record<string, string>, playlist = false): Promise<string> {
  const url = new URL(API + path)
  for (const [k, v] of Object.entries({ ...params, key })) url.searchParams.set(k, v)
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(5000) })
  } catch {
    throw errors.unavailable(
      playlist ? "YouTube didn't answer. Try again in a moment." : "YouTube search didn't answer. Try again, or paste a link.",
    )
  }
  const body = await res.text()
  if (res.ok) return body
  let reason = ''
  try {
    reason = String((JSON.parse(body) as { error?: { errors?: { reason?: string }[] } }).error?.errors?.[0]?.reason ?? '')
  } catch {
    /* no reason given */
  }
  console.warn('youtube error', res.status, reason)
  if (playlist) {
    throw res.status === 403 || res.status === 404
      ? errors.video("That playlist is private or doesn't exist")
      : errors.unavailable("YouTube didn't answer. Try again in a moment.")
  }
  throw errors.unavailable(
    reason.includes('quota')
      ? "Search has reached today's YouTube limit. Paste a link instead."
      : 'YouTube search is unavailable right now. Paste a link instead.',
  )
}

export interface SearchResult {
  video_id: string
  title: string
  channel: string
  thumbnail_url: string
  duration: number | null
  is_live: boolean
}

export async function search(key: string, q: string): Promise<SearchResult[]> {
  const results = JSON.parse(
    youtube_answer(
      'search',
      await call(key, 'search', {
        part: 'snippet',
        type: 'video',
        videoEmbeddable: 'true',
        safeSearch: 'moderate',
        maxResults: '12',
        q,
      }),
    ),
  ) as SearchResult[]
  if (results.length) {
    try {
      const ids = results.map((r) => r.video_id).join(',')
      const d = JSON.parse(youtube_answer('durations', await call(key, 'videos', { part: 'contentDetails', id: ids }))) as Record<
        string,
        number | null
      >
      for (const r of results) r.duration = d[r.video_id] ?? null
    } catch (err) {
      if (!(err instanceof AppError)) throw err
    }
  }
  return results
}

export interface PlaylistVideo {
  video_id: string
  title: string
  channel: string
}

export async function playlist(key: string, listId: string, max: number): Promise<PlaylistVideo[]> {
  const ids = JSON.parse(
    youtube_answer('playlist', await call(key, 'playlistItems', { part: 'contentDetails', maxResults: '50', playlistId: listId }, true)),
  ) as string[]
  if (!ids.length) return []
  const videos = JSON.parse(
    youtube_answer('playable', await call(key, 'videos', { part: 'snippet,status', id: ids.join(',') })),
  ) as PlaylistVideo[]
  return ids.flatMap((id) => videos.find((v) => v.video_id === id) ?? []).slice(0, max)
}

export interface Trending {
  region: string
  fetched_at: number
  genres: { name: string; videos: { id: string }[] }[]
}

/** Same list as `server/src/trending.rs`. */
const GENRES: [string, string | null][] = [
  ['Trending', null],
  ['Music', '10'],
  ['Gaming', '20'],
  ['Film & Animation', '1'],
  ['Entertainment', '24'],
  ['Comedy', '23'],
  ['Sports', '17'],
  ['Science & Technology', '28'],
]

export async function trending(key: string, region: string): Promise<Trending | null> {
  const genres: Trending['genres'] = []
  const covers = new Set<string>()
  for (const [name, category] of GENRES) {
    try {
      const params: Record<string, string> = {
        part: 'snippet,contentDetails,status',
        chart: 'mostPopular',
        regionCode: region,
        maxResults: '50',
      }
      if (category) params.videoCategoryId = category
      const videos = (JSON.parse(youtube_answer('chart', await call(key, 'videos', params))) as { id: string }[]).slice(0, 6)
      if (!videos.length) continue
      // Start with a picture no earlier genre uses.
      const i = videos.findIndex((v) => !covers.has(v.id))
      if (i > 0) videos.unshift(...videos.splice(i, 1))
      covers.add(videos[0]!.id)
      genres.push({ name, videos })
    } catch {
      /* YouTube has no chart for this genre */
    }
  }
  return genres.length ? { region, fetched_at: Date.now(), genres } : null
}
