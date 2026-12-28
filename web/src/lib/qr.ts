// A small QR code encoder for links: bytes, error correction M, versions 1-6
// (up to 106 characters). ISO/IEC 18004.

/** Per version: total codewords, error correction per block, blocks. */
const VERSIONS = [
  [26, 10, 1],
  [44, 16, 1],
  [70, 26, 1],
  [100, 18, 2],
  [134, 24, 2],
  [172, 16, 4],
] as const

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x
  LOG[x] = i
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0)

function correction(data: number[], count: number): number[] {
  // The generator polynomial, highest power first, without its leading 1.
  let gen = [1]
  for (let i = 0; i < count; i++) {
    const next = [...gen, 0]
    gen.forEach((g, j) => (next[j + 1]! ^= mul(g, EXP[i]!)))
    gen = next
  }
  const rest: number[] = new Array<number>(count).fill(0)
  for (const d of data) {
    const f = d ^ rest.shift()!
    rest.push(0)
    for (let j = 0; j < count; j++) rest[j]! ^= mul(gen[j + 1]!, f)
  }
  return rest
}

/** Rows of dark (true) and light modules, or null when the text is too long. */
export function qrCode(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)]
  const index = VERSIONS.findIndex(([total, ecc, blocks]) => bytes.length + 2 <= total - ecc * blocks)
  const spec = VERSIONS[index]
  if (!spec) return null
  const [total, ecc, blocks] = spec
  const capacity = total - ecc * blocks

  // Mode 0100, an 8-bit length, the bytes and a 4-bit end: shifted by half a byte.
  const data = [0x40 | (bytes.length >> 4)]
  let low = bytes.length & 15
  for (const b of bytes) {
    data.push((low << 4) | (b >> 4))
    low = b & 15
  }
  data.push(low << 4)
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad)

  // Blocks are interleaved. When they are uneven, the last ones are longer.
  const small = Math.floor(capacity / blocks)
  const uneven = capacity % blocks
  const parts: number[][] = []
  for (let b = 0, at = 0; b < blocks; b++) {
    const len = small + (b >= blocks - uneven ? 1 : 0)
    parts.push(data.slice(at, at + len))
    at += len
  }
  const checks = parts.map((p) => correction(p, ecc))
  const words: number[] = []
  for (let i = 0; i <= small; i++) for (const p of parts) if (i < p.length) words.push(p[i]!)
  for (let i = 0; i < ecc; i++) for (const c of checks) words.push(c[i]!)

  const size = 21 + index * 4
  const grid: (boolean | null)[][] = Array.from({ length: size }, () => new Array<boolean | null>(size).fill(null))
  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && c >= 0 && r < size && c < size) grid[r]![c] = dark
  }
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++)
      for (let c = -1; c <= 7; c++) {
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3))
        set(r0 + r, c0 + c, ring !== 2 && ring !== 4)
      }
  }
  finder(0, 0)
  finder(0, size - 7)
  finder(size - 7, 0)
  if (index > 0) {
    const at = size - 7
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(at + r, at + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
  }
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  // Format: error correction M and mask 0, always the same 15 bits.
  const format = 0x5412
  const bit = (i: number) => ((format >> i) & 1) === 1
  for (let i = 0; i < 6; i++) {
    set(i, 8, bit(i))
    set(8, i, bit(14 - i))
  }
  set(7, 8, bit(6))
  set(8, 8, bit(7))
  set(8, 7, bit(8))
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i))
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i))
  set(size - 8, 8, true)

  // Data runs in two-wide columns from the bottom right, up and down in turn.
  let i = 0
  let up = true
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step
      for (const c of [right, right - 1]) {
        if (grid[r]![c] !== null) continue
        const dark = i < words.length * 8 && ((words[i >> 3]! >> (7 - (i & 7))) & 1) === 1
        i++
        grid[r]![c] = dark !== ((r + c) % 2 === 0)
      }
    }
    up = !up
  }
  return grid as boolean[][]
}

/** The dark modules as one SVG path, in a square of `size` units. */
export function qrPath(text: string): { size: number; d: string } | null {
  const grid = qrCode(text)
  if (!grid) return null
  let d = ''
  grid.forEach((row, y) => row.forEach((dark, x) => dark && (d += `M${x} ${y}h1v1h-1z`)))
  return { size: grid.length, d }
}
