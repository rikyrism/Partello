import { describe, expect, it } from 'vitest'
import { leakJudge, leakScore } from '../features/call/leak'

/** Loudness that rises and falls like speech or film, always the same for a seed. */
function sound(seed: number, length = 170): number[] {
  let state = seed
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647
  let level = -30
  return Array.from({ length }, () => {
    if (random() < 0.25) level = -48 + random() * 34
    return level + random() * 3
  })
}
const WINDOW = 160
const film = sound(7)

describe('leakScore', () => {
  it('hears the film in the microphone, quieter, later and with noise', () => {
    const noise = sound(99)
    const mic = film.map((_, i) => Math.max(-60, (film[i - 4] ?? -40) - 14 + (noise[i]! + 30) / 6))
    expect(leakScore(film.slice(0, WINDOW), mic.slice(0, WINDOW))).toBeGreaterThan(0.8)
  })

  it('does not take talking for the film', () => {
    const scores = Array.from({ length: 300 }, (_, i) => leakScore(sound(i * 2 + 11).slice(0, WINDOW), sound(i * 2 + 5000).slice(0, WINDOW))!)
    expect(scores.filter((s) => s > 0.6)).toEqual([])
    // Nor does talking keep an old leak alive.
    expect(scores.filter((s) => s > 0.5).length).toBeLessThan(5)
  })

  it('says nothing about a silent film, and clears a silent microphone', () => {
    const quiet = Array<number>(WINDOW).fill(-60)
    expect(leakScore(quiet, film.slice(0, WINDOW))).toBeNull()
    expect(leakScore(film.slice(0, WINDOW), quiet)).toBe(0)
  })
})

describe('leakJudge', () => {
  it('needs three seconds to notice and fifteen to forgive', () => {
    const judge = leakJudge()
    expect([0.9, 0.9, 0.1, 0.9, 0.9, null, 0.9].map(judge)).toEqual([false, false, false, false, false, false, true])
    expect(Array.from({ length: 14 }, () => judge(0)).every(Boolean)).toBe(true)
    expect(judge(0.9)).toBe(true)
    expect(Array.from({ length: 15 }, () => judge(0)).at(-1)).toBe(false)
  })

  it('goes on from an earlier leak', () => {
    const judge = leakJudge(true)
    expect(Array.from({ length: 15 }, () => judge(0)).at(-1)).toBe(false)
  })
})
