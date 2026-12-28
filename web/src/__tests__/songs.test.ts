import { describe, expect, it } from 'vitest'
import { matching, ranked } from '../features/queue/songs'
import type { Song } from '../realtime/protocol'

const song = (video_id: string, title: string, author: string, plays: number, last_at = 0): Song => ({
  video_id,
  title,
  author,
  plays,
  last_at,
  thumbnail_url: '',
})
const songs = [
  song('a', 'Neck Deep - December', 'Hopeless Records', 2, 5),
  song('b', "Neck Deep - Can't Kick Up The Roots", 'Hopeless Records', 7, 1),
  song('c', 'Señorita', 'Shawn', 2, 9),
  song('d', '晴天', '周杰倫', 1, 1),
]
const ids = (list: Song[]) => list.map((s) => s.video_id).join('')

describe('songs played before', () => {
  it('ranks by plays, then by the last time', () => {
    expect(ids(ranked(songs))).toBe('bcad')
  })

  it('finds a song by the start of its words, in any order', () => {
    expect(ids(matching(songs, 'dec neck', 5))).toBe('a')
    expect(ids(matching(songs, 'neck', 5))).toBe('ba')
    expect(ids(matching(songs, 'neck', 1))).toBe('b')
    expect(ids(matching(songs, 'cant kick', 5))).toBe('b')
    expect(ids(matching(songs, 'senor', 5))).toBe('c')
    expect(ids(matching(songs, '天', 5))).toBe('d')
    expect(ids(matching(songs, 'ember', 5))).toBe('')
    expect(ids(matching(songs, ' - ', 5))).toBe('')
  })
})
