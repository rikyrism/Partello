// Makes an MP4 watchable while it is still uploading.
//
// An MP4 has an index (`moov`) that players need first, but many programs
// write it at the very end of the file. This finds it and returns the same
// file with the index moved in front of the media data. Nothing is re-encoded
// and only the index is read into memory: the result is made of slices of the
// original file. Anything unusual is returned untouched, and then simply plays
// once the upload is complete.

const MOOV_MAX = 64 * 1024 * 1024
const BOXES_MAX = 1000
/** Boxes inside the index that lead to the chunk offsets. */
const PARENTS = new Set(['trak', 'mdia', 'minf', 'stbl'])
/** Inside the index: compressed, fragmented or encrypted files are left alone. */
const UNUSUAL = new Set(['cmov', 'mvex', 'saio'])

interface Box {
  type: string
  start: number
  size: number
  head: number
}

function readBox(v: DataView, at: number, start: number, end: number): Box | null {
  if (at + 8 > v.byteLength) return null
  const type = String.fromCharCode(v.getUint8(at + 4), v.getUint8(at + 5), v.getUint8(at + 6), v.getUint8(at + 7))
  let size = v.getUint32(at)
  let head = 8
  if (size === 1) {
    if (at + 16 > v.byteLength) return null
    size = Number(v.getBigUint64(at + 8))
    head = 16
  } else if (size === 0) {
    size = end - start
  }
  return size >= head && start + size <= end ? { type, start, size, head } : null
}

const view = async (b: Blob) => new DataView(await b.arrayBuffer())

/** `file` with its index first when that is possible, else `file` itself. */
export async function indexFirst(file: Blob): Promise<Blob> {
  try {
    let media: Box | undefined
    let index: Box | undefined
    let pos = 0
    for (let n = 0; pos < file.size && !index; n++) {
      const box = readBox(await view(file.slice(pos, pos + 16)), 0, pos, file.size)
      if (!box || n > BOXES_MAX || box.type === 'moof' || box.type === 'meta') return file
      if (pos === 0 && box.type !== 'ftyp') return file
      if (box.type === 'mdat') media ??= box
      if (box.type === 'moov') index = box
      pos += box.size
    }
    // No index, already first, or one that runs to the end without a size.
    if (!index || !media || index.size > MOOV_MAX) return file
    const moov = await view(file.slice(index.start, index.start + index.size))
    if (moov.getUint32(0) === 0) return file
    if (!shiftOffsets(moov, index.head, index.size, media.start, index)) return file
    return new Blob([
      file.slice(0, media.start),
      moov.buffer as ArrayBuffer,
      file.slice(media.start, index.start),
      file.slice(index.start + index.size),
    ])
  } catch {
    return file
  }
}

/** Points the index at where the media data will be; false when it cannot. */
function shiftOffsets(v: DataView, from: number, to: number, insertedAt: number, index: Box): boolean {
  const moved = (offset: number) => (offset >= insertedAt && offset < index.start ? offset + index.size : offset)
  let at = from
  while (at < to) {
    const box = readBox(v, at, at, to)
    if (!box || UNUSUAL.has(box.type)) return false
    const body = at + box.head
    if (PARENTS.has(box.type)) {
      if (!shiftOffsets(v, body, at + box.size, insertedAt, index)) return false
    } else if (box.type === 'stco' || box.type === 'co64') {
      const width = box.type === 'stco' ? 4 : 8
      const count = v.getUint32(body + 4)
      if (body + 8 + count * width > at + box.size) return false
      for (let i = 0; i < count; i++) {
        const p = body + 8 + i * width
        if (width === 8) {
          v.setBigUint64(p, BigInt(moved(Number(v.getBigUint64(p)))))
        } else {
          const next = moved(v.getUint32(p))
          // Past 4 GB the short form has no room for the new place.
          if (next > 0xffffffff) return false
          v.setUint32(p, next)
        }
      }
    }
    at += box.size
  }
  return true
}
