// What a video's title says about the song, and its timed lyrics.

export interface Song {
  title: string
  artist: string
}

const DASH = /\s+[-–—]\s+/
const norm = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')

/** Brackets and "feat." say who else sings or which upload it is, not the name. */
function clean(s: string): string {
  const plain = s
    .replace(/[([【［（][^)\]】］）]*[)\]】］）]/g, ' ')
    .replace(/\s+(?:feat|ft|featuring)\b\.?.*$/i, '')
    .replace(/\s+(?:official|lyrics?|lirik)(?:\s+(?:music|lyrics?|video|audio|mv|hd))*\s*$/i, '')
    .replace(/["“”]/g, '')
    .replace(/\s+/g, ' ')
    // What the removed parts leave behind: "December (again) [ft. X] - Official Video".
    .replace(/\s+[-–—|:]+\s*$/, '')
    .trim()
  return plain || s.trim()
}

/** "Artist - Song (Official Video) | Label" and YouTube Music's "Artist - Topic". */
export function songOf(video: { title: string; author: string | null }): Song {
  const channel = (video.author ?? '').trim()
  const topic = /^(.*) - Topic$/.exec(channel)
  if (topic) return { title: clean(video.title), artist: topic[1]!.trim() }
  const uploader = channel.replace(/VEVO$/i, '').replace(/\s+official.*$/i, '').trim()
  const main = video.title.split(/\s+[|｜]\s+|\s*\/\/\s*/)[0]!
  const [first, ...rest] = main.split(DASH)
  if (!rest.length) return { title: clean(main), artist: uploader }
  const second = rest.join(' - ')
  const by = norm(uploader)
  const matches = (s: string) => !!by && !!norm(clean(s)) && (by.includes(norm(clean(s))) || norm(clean(s)).includes(by))
  // Some write "Song - Artist"; the channel tells which one is the artist.
  return matches(second) && !matches(first!)
    ? { title: clean(first!), artist: clean(second) }
    : { title: clean(second), artist: clean(first!) }
}

export interface LyricLine {
  /** Seconds into the song. */
  at: number
  /** Empty: nobody sings here. */
  text: string
  /** When each piece of the line is really sung, where someone timed the words. */
  words?: TimedWord[]
}

export interface TimedWord {
  /** Seconds into the song. */
  at: number
  until: number
  /** Letters of the line before and after this piece. */
  from: number
  to: number
}

/** LRC: "[01:23.45] words", possibly with several times for one line. */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const row of lrc.split(/\r?\n/)) {
    const tags = /^(?:\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/.exec(row)
    if (!tags) continue
    const text = row
      .slice(tags[0].length)
      .replace(/<\d+:\d+(?:\.\d+)?>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    for (const [, m, s, f] of tags[0].matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)) {
      lines.push({ at: Number(m) * 60 + Number(s) + Number(`0.${f ?? 0}`), text })
    }
  }
  return lines.sort((a, b) => a.at - b.at)
}

/** Without singing for this long (seconds), the line steps back. */
const BREAK = 4

/** A value in the file: bare, or in single or double quotes. */
function unquote(value: string): string {
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  if (!value.startsWith('"')) return value
  try {
    return String(JSON.parse(value))
  } catch {
    return value.slice(1, -1)
  }
}

/**
 * LRCLIB's own file, which knows the time of every word. It is YAML, of which
 * only the regular part under `lines:` is read: a line's fields are indented
 * by two, those of its words by four.
 */
export function parseTimedWords(file: string): LyricLine[] {
  interface Piece { text: string; start: number }
  const found: { text: string; start: number; end: number; pieces: Piece[] }[] = []
  let inside = false
  for (const row of file.split(/\r?\n/)) {
    const field = /^( *)(- )?([a-z_]+):(?: (.*))?$/.exec(row)
    if (!field) continue
    const [, indent = '', item, key, value = ''] = field
    if (!indent && !item) {
      inside = key === 'lines'
      continue
    }
    if (!inside) continue
    const line = found.at(-1)
    if (key === 'text' && !indent) found.push({ text: unquote(value), start: NaN, end: NaN, pieces: [] })
    else if (key === 'text') line?.pieces.push({ text: unquote(value), start: NaN })
    else if (line && key === 'start_ms') (indent.length > 2 ? (line.pieces.at(-1) ?? line) : line).start = Number(value) / 1000
    else if (line && key === 'end_ms' && indent.length === 2) line.end = Number(value) / 1000
  }
  const sung = found.filter((l) => Number.isFinite(l.start) && l.text.trim()).sort((a, b) => a.start - b.start)
  return sung.flatMap((l, i) => {
    const next = sung[i + 1]?.start ?? Infinity
    const end = l.end > l.start ? Math.min(l.end, Math.max(next, l.start)) : Math.min(next, l.start + 6)
    const line: LyricLine = { at: l.start, text: l.text.trim() }
    const words = timedWords(line.text, l.text.length - l.text.trimStart().length, l.pieces, end)
    if (words) line.words = words
    return next - end >= BREAK ? [line, { at: end, text: '' }] : [line]
  })
}

/** Only when the pieces are the line and follow each other; else its words are guessed. */
function timedWords(text: string, lead: number, pieces: { text: string; start: number }[], end: number): TimedWord[] | null {
  if (!pieces.length || pieces.map((p) => p.text).join('').trim() !== text) return null
  let letters = -lead
  const words: TimedWord[] = []
  for (const [i, piece] of pieces.entries()) {
    if (!Number.isFinite(piece.start) || piece.start < (pieces[i - 1]?.start ?? 0)) return null
    const from = Math.max(0, letters)
    letters += piece.text.length
    words.push({ at: piece.start, until: Math.max(piece.start, pieces[i + 1]?.start ?? end), from, to: Math.min(text.length, letters) })
  }
  return words
}

/** One answer of LRCLIB (https://lrclib.net/docs). */
export interface LyricsMatch {
  id: number
  trackName: string
  artistName: string
  duration: number
  syncedLyrics: string | null
  /** The same with a time for every word, when `hasWordSync`. */
  lyricsfile?: string | null
  hasWordSync?: boolean
}

/** The lines to show: those with timed words, where they can be read. */
export function linesOf(m: Pick<LyricsMatch, 'syncedLyrics' | 'lyricsfile' | 'hasWordSync'>): LyricLine[] {
  const timed = m.hasWordSync && m.lyricsfile ? parseTimedWords(m.lyricsfile) : []
  return timed.length || !m.syncedLyrics ? timed : parseLrc(m.syncedLyrics)
}

/** Versions this close in length (seconds) are the same recording. */
const SAME = 3

/** The same song in the version closest to this one's length; of equals, one with timed words. */
export function bestMatch(list: LyricsMatch[], song: Song, duration: number | null): LyricsMatch | null {
  const title = norm(song.title)
  const artist = norm(song.artist)
  const near = (a: string, b: string) => !!a && !!b && (a.includes(b) || b.includes(a))
  const off = (m: LyricsMatch) => (duration ? Math.abs(m.duration - duration) : 0)
  const fits = list.filter((m) => {
    if (!m.syncedLyrics || m.duration < 30) return false
    const name = norm(m.trackName)
    const by = norm(m.artistName)
    if (!near(name, title)) return false
    // Another artist's song of the same name has other words.
    return near(by, artist) || (!!artist && name.includes(artist))
  })
  // A video with a long intro still has the song; a different cut by minutes doesn't.
  const close = fits.filter((m) => off(m) <= 90)
  const far = (m: LyricsMatch) => Math.max(0, off(m) - SAME)
  const plain = (m: LyricsMatch) => (m.hasWordSync && m.lyricsfile ? 0 : 1)
  return close.sort((a, b) => far(a) - far(b) || plain(a) - plain(b) || off(a) - off(b))[0] ?? null
}

/** The line that is sung at `time`: its index, or -1 before the first. */
export function lineAt(lines: LyricLine[], time: number): number {
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid]!.at <= time) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

/** How long a line is probably sung: up to the next one, but no slower than people sing. */
export function sungFor(lines: LyricLine[], i: number): number {
  const line = lines[i]!
  const gap = (lines[i + 1]?.at ?? line.at + 6) - line.at
  return Math.max(0.4, Math.min(gap * 0.92, 1.2 + line.text.length * 0.13))
}

/** How much of a line has been sung at `time`, 0 to 1, in the steps of `wordsOf`. */
export function sungShare(lines: LyricLine[], i: number, time: number): number {
  const line = lines[i]!
  if (!line.words) return Math.min(1, Math.max(0, (time - line.at) / sungFor(lines, i)))
  const word = line.words.findLast((w) => w.at <= time)
  if (!word) return 0
  if (word === line.words.at(-1) && time >= word.until) return 1
  const through = word.until > word.at ? Math.min(1, (time - word.at) / (word.until - word.at)) : 1
  return (word.from + (word.to - word.from) * through) / line.text.length
}

/** Chinese and Japanese may wrap after any character, a hyphenated word after its hyphens. */
const STEP = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]\p{M}*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー‐–—-]*[‐–—-]+|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー‐–—-]+/gu
/** These wrap between words too, but write no spaces: only a dictionary knows where. */
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

function dictionaryWords(run: string): string[] {
  if (!UNSPACED.test(run) || typeof Intl.Segmenter !== 'function') return [run]
  return Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(run), (s) => s.segment)
}

/**
 * The steps of the highlighter, with the share of the line at which each
 * begins and ends. A line may only wrap between two steps: the highlight is
 * one box per step and cannot follow half a word to the next row.
 */
export function wordsOf(text: string): { word: string; from: number; len: number; space: boolean }[] {
  const steps = Array.from(text.matchAll(STEP), (m) => {
    let at = m.index
    return dictionaryWords(m[0]).map((word) => {
      const step = { word, at }
      at += word.length
      return step
    })
  }).flat()
  return steps.map(({ word, at }, i) => {
    const next = steps[i + 1]?.at ?? text.length
    return { word, from: at / text.length, len: (next - at) / text.length, space: next > at + word.length }
  })
}
