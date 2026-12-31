import { describe, expect, it } from 'vitest'
import { bestMatch, lineAt, parseLrc, parseTimedWords, songOf, sungFor, sungShare, wordsOf, type LyricsMatch } from '../features/music/song'
import { qrCode } from '../lib/qr'

describe('songOf', () => {
  it.each([
    ['Just Give Me a Reason (feat. Nate Ruess)', 'P!nk - Topic', 'Just Give Me a Reason', 'P!nk'],
    ['Neck Deep - December (again) [ft. Mark Hoppus] - Official Music Video', 'Hopeless Records', 'December', 'Neck Deep'],
    ['Bernadya - Satu Bulan (Official Lyric Video)', 'Bernadya', 'Satu Bulan', 'Bernadya'],
    ['Maulana Ardiansyah Feat Laila Ayu - Rindu Tapi Jauh (LIVE PERFORMANCE) | Apa Kabarkah', 'Maulana Ardiansyah', 'Rindu Tapi Jauh', 'Maulana Ardiansyah'],
    ['Dan... - Sheila On 7', 'Sheila On 7', 'Dan...', 'Sheila On 7'],
    ['Yellow', 'ColdplayVEVO', 'Yellow', 'Coldplay'],
    ['晴天', '周杰倫 Jay Chou', '晴天', '周杰倫 Jay Chou'],
    ['(Intro)', 'X - Topic', '(Intro)', 'X'],
  ])('reads %s', (title, author, song, artist) => {
    expect(songOf({ title, author })).toEqual({ title: song, artist })
  })
})

describe('lyrics', () => {
  it('reads LRC with several times, no fraction and empty lines', () => {
    expect(parseLrc('[ar:X]\n[00:12.50]Satu\n[00:05]Dua\r\n[00:20.1][01:00.123] Tiga  kata\n[00:30.00]\nno time')).toEqual([
      { at: 5, text: 'Dua' },
      { at: 12.5, text: 'Satu' },
      { at: 20.1, text: 'Tiga kata' },
      { at: 30, text: '' },
      { at: 60.123, text: 'Tiga kata' },
    ])
  })

  it('finds the current line', () => {
    const lines = [{ at: 1, text: 'a' }, { at: 3, text: 'b' }]
    expect([0, 1, 2.9, 3, 99].map((t) => lineAt(lines, t))).toEqual([-1, 0, 0, 1, 1])
    expect(lineAt([], 5)).toBe(-1)
  })

  it('sweeps no longer than the line lasts', () => {
    const lines = [{ at: 0, text: 'pendek' }, { at: 60, text: 'x' }, { at: 60.5, text: 'baris yang agak panjang sekali' }]
    expect(sungFor(lines, 0)).toBeLessThan(3)
    expect(sungFor(lines, 1)).toBeLessThanOrEqual(0.5)
    const words = wordsOf('dua kata')
    expect(words.at(-1)!.from + words.at(-1)!.len).toBeCloseTo(1)
    expect(wordsOf('故事的小黄花')).toHaveLength(6)
  })

  // A step that wraps in the middle loses its highlight, so steps end where a line may break.
  it.each([
    ['Korean by word', '어떤 음이 좋을까', ['어떤', '음이', '좋을까']],
    ['Japanese by character, also around spaces', '夢ならば どれ　ほど', [...'夢ならばどれほど']],
    ['Latin words inside Japanese whole', '君とLove songを', ['君', 'と', 'Love', 'song', 'を']],
    ['Thai by word', 'ฉันรักเธอ', ['ฉัน', 'รัก', 'เธอ']],
    ['hyphens', 'fah-fah, no', ['fah-', 'fah,', 'no']],
  ])('steps through %s', (_, text, words) => {
    const steps = wordsOf(text)
    expect(steps.map((w) => w.word)).toEqual(words)
    // Together they are the whole line, without holes.
    steps.forEach((w, i) => expect(w.from + w.len).toBeCloseTo(steps[i + 1]?.from ?? 1))
    expect(steps.map((w) => w.word + (w.space ? ' ' : '')).join('')).toBe(text.replace(/\s/g, ' '))
  })

  it('picks the closest version by the same artist', () => {
    const m = (trackName: string, artistName: string, duration: number, syncedLyrics: string | null = '[00:01]x'): LyricsMatch => ({ id: 1, trackName, artistName, duration, syncedLyrics })
    const song = { title: 'Satu Bulan', artist: 'Bernadya' }
    const list = [m('Satu Bulan', 'Bernadya', 230), m('Satu Bulan', 'Bernadya', 200), m('Satu Bulan', 'Orang Lain', 199), m('Satu Bulan', 'Bernadya', 4), m('Satu Bulan', 'Bernadya', 199, null)]
    expect(bestMatch(list, song, 199)?.duration).toBe(200)
    expect(bestMatch(list, song, 900)).toBeNull()
    expect(bestMatch([m('Satu Bulan', 'Orang Lain', 199)], song, 199)).toBeNull()
    expect(bestMatch([m('Bernadya - Satu Bulan', 'uploader', 199)], song, null)).not.toBeNull()
  })
})

describe('timed words', () => {
  const file = `version: '1.0'
metadata:
  title: Test
lines:
- text: 'Red: it''s blue'
  start_ms: 1000
  end_ms: 4000
  words:
  - text: 'Red: '
    start_ms: 1000
  - text: 'it''s '
    start_ms: 3000
  - text: blue
    start_ms: 3500
- text: 紅藍
  start_ms: 12000
  end_ms: 14000
  words:
  - text: 紅
    start_ms: 12000
  - text: 藍
    start_ms: 13000
- text: green tea
  start_ms: 14000
  end_ms: 16000
  words:
  - text: something else
    start_ms: 14000
plain: |-
  text: not a line
`
  const lines = parseTimedWords(file)

  it('reads lines, words and the breaks between them', () => {
    expect(lines.map((l) => [l.at, l.text])).toEqual([[1, "Red: it's blue"], [4, ''], [12, '紅藍'], [14, 'green tea'], [16, '']])
    expect(lines[0]!.words).toEqual([
      { at: 1, until: 3, from: 0, to: 5 },
      { at: 3, until: 3.5, from: 5, to: 10 },
      { at: 3.5, until: 4, from: 10, to: 14 },
    ])
  })

  it('guesses when the words are not those of the line', () => {
    expect(lines[3]!.words).toBeUndefined()
    expect(sungShare(lines, 3, 14)).toBe(0)
    expect(sungShare(lines, 3, 30)).toBe(1)
  })

  it('has a word done exactly when the next one starts', () => {
    const [red, its, blue] = wordsOf(lines[0]!.text)
    expect(sungShare(lines, 0, 0.5)).toBe(0)
    expect(sungShare(lines, 0, 2)).toBeCloseTo(red!.len / 2)
    expect(sungShare(lines, 0, 3)).toBeCloseTo(its!.from)
    expect(sungShare(lines, 0, 3.5)).toBeCloseTo(blue!.from)
    expect(sungShare(lines, 0, 4)).toBe(1)
    expect(sungShare(lines, 2, 13)).toBeCloseTo(wordsOf('紅藍')[1]!.from)
  })

  it('prefers timed words among versions of the same length', () => {
    const version = (duration: number, hasWordSync: boolean): LyricsMatch => ({
      id: 1, trackName: 'December', artistName: 'Neck Deep', duration, syncedLyrics: '[00:01]x', lyricsfile: file, hasWordSync,
    })
    const song = { title: 'December', artist: 'Neck Deep' }
    expect(bestMatch([version(219, false), version(221, true)], song, 219)?.duration).toBe(221)
    expect(bestMatch([version(219, false), version(240, true)], song, 219)?.duration).toBe(219)
  })
})

describe('qrCode', () => {
  it('grows with the text and refuses what does not fit', () => {
    expect(qrCode('x'.repeat(14))).toHaveLength(21)
    expect(qrCode('x'.repeat(15))).toHaveLength(25)
    expect(qrCode('x'.repeat(106))).toHaveLength(41)
    expect(qrCode('x'.repeat(107))).toBeNull()
  })
})
