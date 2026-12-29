import { describe, expect, it } from 'vitest'
import { placeCues } from '../features/player/subtitles'

const cue = (startTime: number, endTime: number, text: string, line: number | 'auto' = 'auto') => ({ startTime, endTime, text, line, snapToLines: true })
const track = (...cues: ReturnType<typeof cue>[]) => ({ cues }) as unknown as TextTrack

describe('subtitles of an uploaded film', () => {
  it('stay two rows above the edge at any size, unless the file says where', () => {
    const [one, two, placed] = [cue(1, 2, 'a'), cue(3, 4, 'a\nb'), cue(5, 6, 'c', 0)]
    placeCues(track(one, two, placed), 0, 0.05)
    expect([one.line, two.line, placed.line]).toEqual([85, 80, 0])
    expect([one.snapToLines, placed.snapToLines]).toEqual([false, true])
    placeCues(track(one, two, placed), 0, 0.1)
    expect([one.line, two.line, placed.line]).toEqual([70, 60, 0])
  })

  it('move from the times in the file, however often they are moved', () => {
    const c = cue(1, 2.5, 'a')
    for (const shift of [0.25, 0.5, -0.5]) placeCues(track(c), shift, 0.05)
    expect([c.startTime, c.endTime]).toEqual([0.5, 2])
    placeCues(track(c), -5, 0.05)
    expect([c.startTime, c.endTime]).toEqual([0, 0])
    placeCues(track(c), 0, 0.05)
    expect([c.startTime, c.endTime]).toEqual([1, 2.5])
  })

  it('that are not loaded yet are left alone', () => {
    expect(() => placeCues({ cues: null } as unknown as TextTrack, 1, 0.05)).not.toThrow()
  })
})
