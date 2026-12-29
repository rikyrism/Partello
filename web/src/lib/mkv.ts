// Puts an MKV into an MP4 in the uploader's own browser, for servers that
// cannot do it. The picture is copied as it is; only sound that MP4 players
// don't know is encoded again. The result is written to the browser's private
// disk space, so a film never has to fit in memory.

import { translate } from '../i18n'
import { loadDecoder } from './decoders'

export const isMkv = (file: File) => /\.mkv$/i.test(file.name)

const PREFIX = 'mkv-'
/** Left behind by a tab that was closed halfway. */
const STALE_MS = 24 * 3600_000
/** Without disk space to write to, only files this small are done in memory. */
const MEMORY_MAX = 500 * 1024 * 1024
const PLAYS = ['aac', 'mp3', 'opus']

/** What the caller uploads, and how to free the space afterwards. */
export interface Converted {
  file: File
  release: () => void
}

async function scratch(): Promise<{ dir: FileSystemDirectoryHandle; handle: FileSystemFileHandle; writable: FileSystemWritableFileStream } | null> {
  try {
    const dir = await navigator.storage.getDirectory()
    for await (const [name, entry] of dir.entries()) {
      if (!name.startsWith(PREFIX) || entry.kind !== 'file') continue
      const { lastModified } = await (entry as FileSystemFileHandle).getFile()
      if (Date.now() - lastModified > STALE_MS) await dir.removeEntry(name).catch(() => undefined)
    }
    const handle = await dir.getFileHandle(`${PREFIX}${crypto.randomUUID()}.mp4`, { create: true })
    return { dir, handle, writable: await handle.createWritable() }
  } catch {
    // Private windows and older browsers.
    return null
  }
}

export async function mkvToMp4(file: File, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Converted> {
  const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality, StreamTarget, getFirstEncodableAudioCodec } =
    await import('mediabunny')
  signal.throwIfAborted()
  const name = file.name.replace(/\.mkv$/i, '.mp4')
  const { quota = Infinity, usage = 0 } = (await navigator.storage?.estimate?.().catch(() => null)) ?? {}
  if (quota - usage < file.size * 1.05 && file.size > MEMORY_MAX) {
    throw new Error(translate('This device has too little free space to prepare the video.'))
  }
  const disk = await scratch()
  if (!disk && file.size > MEMORY_MAX) {
    throw new Error(translate('This browser cannot prepare such a large MKV. Try Chrome on a computer, or an MP4.'))
  }
  const release = async () => {
    // A cancelled writer lets go of the file a moment later.
    for (let left = 10; disk && left > 0; left--) {
      const gone = await disk.dir.removeEntry(disk.handle.name).then(
        () => true,
        (err: DOMException) => err.name === 'NotFoundError',
      )
      if (gone) return
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const memory = disk ? null : new BufferTarget()
    const output = new Output({
      // The index goes last; the upload moves it to the front.
      format: new Mp4OutputFormat({ fastStart: false }),
      target: memory ?? new StreamTarget(disk!.writable, { chunked: true }),
    })
    const codec = await getFirstEncodableAudioCodec(['aac', 'opus'])
    const [sound] = await input.getAudioTracks()
    if (sound && !(await sound.canDecode())) await loadDecoder(await sound.getCodec())
    signal.throwIfAborted()
    const conversion = await Conversion.init({
      input,
      output,
      video: (track) => (track.number > 1 ? { discard: true } : {}),
      audio: async (track) => {
        if (track.number > 1) return { discard: true }
        if (PLAYS.includes((await track.getCodec()) ?? '')) return {}
        return { codec: codec ?? 'aac', numberOfChannels: 2, sampleRate: 48_000, quality: new Quality({ bitrate: 192_000 }) }
      },
    })
    const lost = conversion.discardedTracks.find((d) => d.reason !== 'discarded_by_user' && (d.track.type === 'video' || d.track.type === 'audio'))
    if (lost || !conversion.isValid || !conversion.utilizedTracks.some((track) => track.type === 'video')) {
      throw new Error(
        lost?.track.type === 'audio'
          ? translate('The sound in this MKV is in a format browsers cannot read. Convert the video to MP4 with AAC sound first.')
          : translate('This MKV cannot be put into an MP4. Convert it to MP4 with H.264 first.'),
      )
    }
    conversion.onProgress = onProgress
    const stop = () => void conversion.cancel()
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      await conversion.execute()
    } finally {
      signal.removeEventListener('abort', stop)
    }
    const data = memory ? new Blob([memory.buffer!]) : await disk!.handle.getFile()
    return { file: new File([data], name, { type: 'video/mp4' }), release: () => void release() }
  } catch (err) {
    await disk?.writable.abort().catch(() => undefined)
    void release()
    signal.throwIfAborted()
    throw err
  } finally {
    input.dispose()
  }
}
