import { describe, expect, it } from 'vitest'
import { bestMatch, lineAt, parseLrc, songOf, sungFor, wordsOf, type LyricsMatch } from '../features/music/song'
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

  it('picks the closest version by the same artist', () => {
    const m = (trackName: string, artistName: string, duration: number, syncedLyrics: string | null = '[00:01]x'): LyricsMatch => ({ trackName, artistName, duration, syncedLyrics })
    const song = { title: 'Satu Bulan', artist: 'Bernadya' }
    const list = [m('Satu Bulan', 'Bernadya', 230), m('Satu Bulan', 'Bernadya', 200), m('Satu Bulan', 'Orang Lain', 199), m('Satu Bulan', 'Bernadya', 4), m('Satu Bulan', 'Bernadya', 199, null)]
    expect(bestMatch(list, song, 199)?.duration).toBe(200)
    expect(bestMatch(list, song, 900)).toBeNull()
    expect(bestMatch([m('Satu Bulan', 'Orang Lain', 199)], song, 199)).toBeNull()
    expect(bestMatch([m('Bernadya - Satu Bulan', 'uploader', 199)], song, null)).not.toBeNull()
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
