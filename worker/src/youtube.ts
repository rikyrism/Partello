// Calls to YouTube. Reading the answers is shared with the Rust server.
import { AppError, errors, youtube_answer } from './core'
import type { Env } from './env'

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

/** YouTube's category "Music". */
const MUSIC = '10'

/** `music`: only songs, so a line of the lyrics finds its song and not a game. */
export async function search(key: string, q: string, music = false): Promise<SearchResult[]> {
  const results = JSON.parse(
    youtube_answer(
      'search',
      await call(key, 'search', {
        part: 'snippet',
        type: 'video',
        videoEmbeddable: 'true',
        safeSearch: 'moderate',
        maxResults: '12',
        ...(music ? { videoCategoryId: MUSIC } : {}),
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

export interface ChartVideo {
  id: string
  title: string
  channel: string
  thumb: string
  duration: number | null
}

export interface Trending {
  region: string
  fetched_at: number
  /** Which rules the list was made with; a list made with older ones is not shown. */
  rules: number
  genres: { name: string; videos: ChartVideo[] }[]
}

/** Raise it when the choice of videos changes, so the stored list is replaced at once. */
export const TRENDING_RULES = 2

/** Same list as `server/src/trending.rs`. */
export const GENRES: [string, string | null][] = [
  ['Trending', null],
  ['Music', '10'],
  ['Gaming', '20'],
  ['Film & Animation', '1'],
  ['Entertainment', '24'],
  ['Comedy', '23'],
  ['Sports', '17'],
  ['Science & Technology', '28'],
]
const PER_GENRE = 6
const CHART_PAGES = 4
/** Pictures looked at per genre: the free plan allows 50 requests to other sites per run. */
const LOOKS = 40

/**
 * One genre's chart without Shorts and without revealing thumbnails. `seen`
 * remembers verdicts, because a video can be in several charts.
 */
export async function chart(env: Env, category: string | null, seen: Record<string, boolean>): Promise<ChartVideo[]> {
  const good: ChartVideo[] = []
  let page: string | undefined
  let looks = 0
  for (let n = 0; n < CHART_PAGES; n++) {
    const params: Record<string, string> = {
      part: 'snippet,contentDetails,status',
      chart: 'mostPopular',
      regionCode: env.TRENDING_REGION,
      maxResults: '50',
    }
    if (category) params.videoCategoryId = category
    if (page) params.pageToken = page
    const body = await call(env.YOUTUBE_API_KEY!, 'videos', params)
    const videos = JSON.parse(youtube_answer('chart', body)) as ChartVideo[]
    while (videos.length) {
      const some = videos.splice(0, PER_GENRE)
      const verdicts = await Promise.all(
        some.map(async (v) => {
          if (seen[v.id] === undefined && looks < LOOKS) {
            looks++
            const verdict = await decent(env, v.id)
            if (verdict !== null) seen[v.id] = verdict
          }
          return seen[v.id] === true
        }),
      )
      for (const [i, v] of some.entries()) if (verdicts[i] && !good.some((g) => g.id === v.id)) good.push(v)
      if (good.length >= PER_GENRE) return good.slice(0, PER_GENRE)
      if (looks >= LOOKS) return good
    }
    page = (JSON.parse(body) as { nextPageToken?: string }).nextPageToken
    if (!page) break
  }
  return good
}

const MODEL = '@cf/google/gemma-4-26b-a4b-it'
const QUESTION =
  'Look at the clothing and pose of every person in this video thumbnail, including drawn characters. Rate the most revealing one: ' +
  '0 = nobody or fully covered; 1 = ordinary clothes, sleeveless or short sleeves; 2 = visible cleavage, low-cut or strappy top, ' +
  'bare midriff, very short or skin-tight outfit; 3 = underwear, swimwear, nudity, sexual pose or kissing. Answer with the number only.'

/**
 * Whether a thumbnail suits the front page, by a vision model on Workers AI
 * (about 3 of the 10,000 free neurons a day). Null when it cannot be told; such
 * a video is left out too.
 */
async function decent(env: Env, id: string): Promise<boolean | null> {
  try {
    const res = await fetch(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(5000) })
    if (!res.ok) return null
    let raw = ''
    for (const b of new Uint8Array(await res.arrayBuffer())) raw += String.fromCharCode(b)
    const answer = (await env.AI.run(
      MODEL,
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: QUESTION },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${btoa(raw)}` } },
            ],
          },
        ],
        max_tokens: 5,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
      },
      { signal: AbortSignal.timeout(20_000) },
    )) as { choices?: { message?: { content?: string | null } }[] }
    const score = /^\s*([0-3])\b/.exec(answer.choices?.[0]?.message?.content ?? '')?.[1]
    return score ? Number(score) < 2 : null
  } catch (err) {
    console.warn('a thumbnail could not be checked', err instanceof Error ? err.message : '')
    return null
  }
}
