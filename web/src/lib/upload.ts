// Sends a video file to the room in pieces (the server stores it for the
// room's queue). Pieces keep every request under proxy limits (Cloudflare
// refuses bodies over 100 MB), and a dropped connection resumes where the
// server says it stopped instead of starting over.

import { ApiError } from './api'
import { indexFirst } from './mp4'
import { translate } from '../i18n'

/** Extensions the server accepts; browsers play these everywhere. */
export const UPLOAD_ACCEPT = '.mp4,.m4v,.webm,video/mp4,video/webm'
/** An MKV becomes an MP4 in the browser first (see mkv.ts). */
export const MKV_ACCEPT = `${UPLOAD_ACCEPT},.mkv,video/x-matroska`
/** With merging on the server, these too (they are put into MP4 first). */
export const MERGE_VIDEO_ACCEPT = `${UPLOAD_ACCEPT},.mkv,.mov,.m4s,.flv,.ts`
export const MERGE_AUDIO_ACCEPT = '.mp3,.m4a,.aac,.ogg,.opus,.mp4,.m4s,audio/*'
export const MERGE_SUBTITLE_ACCEPT = '.srt,.vtt,.ass,.ssa'

export type UploadKind = 'video' | 'audio' | 'subtitle'

/** True when browsers play the file as it is (no merge needed). */
export const playsAsIs = (file: File) => /\.(mp4|m4v|webm)$/i.test(file.name)
const RETRIES = 5
const PIECE_BYTES = 8 * 1024 * 1024
/** A piece that makes no progress for this long is abandoned and sent again. */
const STALL_MS = 45_000

/** What the server found in an uploaded video (needs ffprobe there). */
export interface MediaInfo {
  video_codec?: string | null
  audio_codec?: string | null
  /** The picture shows in every major browser. */
  video_ok: boolean
  /** The sound plays in every major browser (or there is none). */
  audio_ok: boolean
  /** Average bitrate: roughly what each viewer downloads per second. */
  kbps?: number | null
  height?: number | null
  duration?: number | null
}

/** An unfinished video that can be watched up to a point already. */
export interface EarlyInfo {
  /** Seconds that have arrived so far. */
  playable: number
  duration: number
  info?: MediaInfo
}

export interface EarlyProgress extends EarlyInfo {
  id: string
  /** Seconds the rest of the upload will take at the speed so far. */
  secondsLeft: number
}

/** Start watching once this share of the file has arrived … */
export const EARLY_SHARE = 0.25
/** … and at least this many seconds of film are there. */
export const EARLY_SECONDS = 45

/**
 * Whether watching can start now without catching up with the upload later:
 * the rest must arrive (with a little to spare) before the film is over.
 */
export function canStartEarly(e: EarlyProgress, share: number): boolean {
  return share >= EARLY_SHARE && e.playable >= EARLY_SECONDS && e.secondsLeft * 1.15 < e.duration
}

/** The share of the file at which `canStartEarly` will say yes, as a guess. */
export function earlyStartShare(e: EarlyProgress, share: number): number {
  const whole = e.secondsLeft / Math.max(0.01, 1 - share)
  return Math.min(0.99, Math.max(share, EARLY_SHARE, 1 - e.duration / (1.15 * whole)))
}

export interface Uploaded {
  id: string
  info?: MediaInfo
}

export interface UploadProgress {
  sent: number
  total: number
}

async function errorOf(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => null)
  const message: string = body?.error?.message ?? ''
  return new ApiError(
    res.status,
    body?.error?.code ?? 'unknown',
    message ? translate(message) : translate('Request failed ({status})', { status: res.status }),
  )
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(id)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

function parse(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * PUTs one piece with XMLHttpRequest, which (unlike fetch) reports upload
 * progress. Rejects when the connection fails or stalls for STALL_MS.
 */
function sendPiece(url: string, token: string, body: Blob, onSent: (bytes: number) => void, signal?: AbortSignal) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    let timer: ReturnType<typeof setTimeout> | undefined
    const stalled = () => {
      clearTimeout(timer)
      timer = setTimeout(() => xhr.abort(), STALL_MS)
    }
    const fail = (message: string) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.aborted ? new DOMException('Aborted', 'AbortError') : new Error(message))
    }
    const onAbort = () => xhr.abort()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => {
      stalled()
      onSent(e.loaded)
    }
    xhr.onload = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ status: xhr.status, body: xhr.responseText })
    }
    xhr.onerror = () => fail(translate("Can't reach Partello. Check your connection and try again."))
    xhr.onabort = () => fail(translate("Can't reach Partello. Check your connection and try again."))
    signal?.addEventListener('abort', onAbort)
    stalled()
    xhr.send(body)
  })
}

/** Uploads `file` and returns its upload id (and, for videos, what is inside) once the server has all of it. */
export async function uploadVideo(
  slug: string,
  token: string,
  file: File,
  onProgress: (p: UploadProgress) => void,
  signal?: AbortSignal,
  kind: UploadKind = 'video',
  /** Told after every piece of a video that can be watched before it is complete. */
  onEarly?: (e: EarlyProgress) => void,
): Promise<Uploaded> {
  const base = `/api/rooms/${encodeURIComponent(slug)}/uploads`
  const auth = { Authorization: `Bearer ${token}` }
  // With the index in front, the part that has arrived can be played.
  const data: Blob = kind === 'video' && /\.(mp4|m4v)$/i.test(file.name) ? await indexFirst(file) : file
  const created = await fetch(base, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: file.name, size: file.size, kind }),
    signal,
  })
  if (!created.ok) throw await errorOf(created)
  const { id, chunk_size: chunk } = (await created.json()) as { id: string; chunk_size: number }

  // Smaller pieces than the server allows: on a slow upload link a stuck
  // piece then costs less, and progress moves more often.
  const piece = Math.min(chunk, PIECE_BYTES)
  let offset = 0
  let failures = 0
  let info: MediaInfo | undefined
  const started = Date.now()
  signal?.addEventListener('abort', () => cancelUpload(slug, token, id), { once: true })
  if (signal?.aborted) cancelUpload(slug, token, id)
  onProgress({ sent: 0, total: file.size })
  while (offset < file.size) {
    const end = Math.min(offset + piece, file.size)
    const at = offset
    let res: { status: number; body: string }
    try {
      res = await sendPiece(
        `${base}/${id}?offset=${offset}`,
        token,
        data.slice(offset, end),
        (n) => onProgress({ sent: at + n, total: file.size }),
        signal,
      )
    } catch (err) {
      // Dropped or stuck (proxies sometimes stall a request forever): try the piece again.
      if (signal?.aborted || ++failures > RETRIES) throw err
      await wait(1000 * 2 ** failures, signal)
      continue
    }
    const body = parse(res.body)
    if (res.status === 409) {
      // The server has a different amount than we thought (a reply got lost).
      const expected = /expected offset (\d+)/.exec(body?.error?.message ?? '')?.[1]
      if (expected != null && ++failures <= RETRIES) {
        offset = Number(expected)
        continue
      }
    }
    if (res.status >= 500 && ++failures <= RETRIES) {
      await wait(1000 * 2 ** failures, signal)
      continue
    }
    if (res.status < 200 || res.status >= 300) {
      const message: string = body?.error?.message ?? ''
      throw new ApiError(
        res.status,
        body?.error?.code ?? 'unknown',
        message ? translate(message) : translate('Request failed ({status})', { status: res.status }),
      )
    }
    offset = (body as { received: number }).received
    info = (body as { info?: MediaInfo }).info ?? info
    failures = 0
    onProgress({ sent: offset, total: file.size })
    const early = (body as { early?: EarlyInfo }).early
    if (early && offset < file.size) {
      onEarly?.({ ...early, id, secondsLeft: ((Date.now() - started) / 1000 / offset) * (file.size - offset) })
    }
  }
  return { id, info }
}

/**
 * Tells the server to delete an upload; a room that is already watching an
 * unfinished one moves on. Also works while the page is closing. Finished films
 * that are in the queue are not touched.
 */
export function cancelUpload(slug: string, token: string, id: string): void {
  void fetch(`/api/rooms/${encodeURIComponent(slug)}/uploads/${id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    keepalive: true,
  }).catch(() => undefined)
}

export interface MergeParts {
  video: string
  audio?: string
  subtitle?: string
  /** More subtitle files (other languages); each viewer picks one. */
  subtitles?: string[]
  /** Re-encode the picture to H.264 (`light`: at most 720p, much smaller). */
  convert?: 'compatible' | 'light'
  /** Seconds to delay the separate sound by (negative: earlier). */
  audio_offset?: number
  /** Seconds to delay the subtitles by (negative: earlier). */
  subtitle_offset?: number
}

/**
 * Puts subtitles on a film that is still uploading, for servers without ffmpeg
 * (they answer once it is done). The film keeps its id.
 */
export async function attachSubtitles(
  slug: string,
  token: string,
  parts: Pick<MergeParts, 'video' | 'subtitles' | 'subtitle_offset'>,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(slug)}/uploads/merge`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(parts),
    signal,
  })
  if (!res.ok) throw await errorOf(res)
}

type MergeStatus = { state: 'working'; progress?: number } | { state: 'done' } | { state: 'failed'; message: string }

/**
 * Has the server combine uploaded parts into one playable MP4 (with
 * subtitles), and waits for it. Returns the id of the result.
 */
export async function mergeUploads(
  slug: string,
  token: string,
  parts: MergeParts,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const base = `/api/rooms/${encodeURIComponent(slug)}/uploads`
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const started = await fetch(`${base}/merge`, { method: 'POST', headers, body: JSON.stringify(parts), signal })
  if (!started.ok) throw await errorOf(started)
  const { id } = (await started.json()) as { id: string }
  let misses = 0
  for (;;) {
    await wait(1000, signal)
    let res: Response
    try {
      res = await fetch(`${base}/${id}`, { headers, signal })
    } catch (err) {
      if (signal?.aborted || ++misses > RETRIES) throw err
      continue
    }
    if (!res.ok) throw await errorOf(res)
    const status = (await res.json()) as MergeStatus
    if (status.state === 'done') return id
    if (status.state === 'working' && status.progress != null) onProgress?.(status.progress)
    if (status.state === 'failed') throw new ApiError(422, 'merge_failed', translate(status.message))
  }
}
