import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allow, LIMITS, read, toTranslate, settle, type Spent } from '../src/translate.ts'

const lrc = (syncedLyrics: string) => ({ syncedLyrics, lyricsfile: null, hasWordSync: false })

test('takes each line of timed lyrics once, without times or empty lines', () => {
  assert.deepEqual(toTranslate(lrc('[ar:X]\n[00:01.00]Satu  dua\n[00:02.00]\n[00:03.00][00:09.00]Tiga\r\n[00:05.00]Satu dua')), ['Satu dua', 'Tiga'])
})

test('takes the words the screen shows when the two copies are spelled differently', () => {
  const lyricsfile = "lines:\n- text: 'Namun, ternyata salah'\n  start_ms: 1000\n  end_ms: 2000\n"
  assert.deepEqual(toTranslate({ syncedLyrics: '[00:01.00]Namun ternyata salah', lyricsfile, hasWordSync: true }), ['Namun, ternyata salah'])
})

test('long lyrics are cut, so a song has a highest price', () => {
  const lines = toTranslate(lrc(Array.from({ length: 900 }, (_, i) => `[00:01.00]${i} ${'x'.repeat(50)}`).join('\n')))
  assert.ok(lines.join('\n').length <= LIMITS.chars)
})

test('pairs answers with their lines, whatever the model leaves out or adds', () => {
  const lines = ['어떤 음이 좋을까', 'Oh yeah', '인사를 건넬 때']
  assert.deepEqual(read('Here you go:\n1| Nada mana yang bagus\n2| oh yeah\n3|  Saat menyapa \n9| x', lines), [
    ['어떤 음이 좋을까', 'Nada mana yang bagus'],
    ['인사를 건넬 때', 'Saat menyapa'],
  ])
  assert.deepEqual(read('SAME', lines), [])
})

test('stops at 150 songs a day and starts again the next day', () => {
  let spent: Spent | null = null
  for (let i = 0; i < LIMITS.songs; i++) {
    spent = allow(spent, '2026-12-31')
    assert.ok(spent, `song ${i}`)
    spent = settle(spent, 40)
  }
  assert.equal(allow(spent, '2026-12-31'), null)
  assert.equal(allow(spent, '2027-01-01')?.songs, 1)
})

test('stays under the free neurons even when every song is the dearest', () => {
  let spent: Spent | null = null
  let last = spent
  while ((spent = allow(last, '2026-12-31'))) last = spent
  assert.ok(last!.neurons <= LIMITS.neurons)
  assert.ok(LIMITS.neurons < 10_000)
})
