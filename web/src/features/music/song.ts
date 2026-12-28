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

/** One answer of LRCLIB (https://lrclib.net/docs). */
export interface LyricsMatch {
  trackName: string
  artistName: string
  duration: number
  syncedLyrics: string | null
}

/** The same song in the version closest to this one's length. */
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
  return close.sort((a, b) => off(a) - off(b))[0] ?? null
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

/** Words with the share of the line at which each begins and ends. */
export function wordsOf(text: string): { word: string; from: number; len: number }[] {
  // Chinese and Japanese have no spaces: every character is a step.
  const words = /\s/.test(text) ? text.split(' ') : /[\u3040-\u30ff\u3400-\u9fff]/.test(text) ? [...text] : [text]
  const total = words.reduce((n, w) => n + w.length + 1, 0)
  let at = 0
  return words.map((word) => {
    const from = at / total
    const len = (word.length + 1) / total
    at += word.length + 1
    return { word, from, len }
  })
}
