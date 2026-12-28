import { describe, expect, it } from 'vitest'
import { moved, placeAfterDrag, slotAt } from '../features/queue/order'

const q = (...ids: string[]) => ids.map((id) => ({ id }))
const ids = (l: { id: string }[]) => l.map((i) => i.id).join('')

describe('queue order', () => {
  it('moves an entry like the server does', () => {
    expect(ids(moved(q('a', 'b', 'c', 'd'), 'd', 0))).toBe('dabc')
    expect(ids(moved(q('a', 'b', 'c', 'd'), 'a', 2))).toBe('bcad')
    expect(ids(moved(q('a', 'b'), 'a', 99))).toBe('ba')
    expect(ids(moved(q('a', 'b'), 'x', 0))).toBe('ab')
  })
  it('takes a place once the row is half covered', () => {
    const rows = [0, 100, 200, 300].map((top) => ({ top, height: 90 }))
    expect(slotAt(rows, 1, 0)).toBe(1)
    expect(slotAt(rows, 1, 50)).toBe(1)
    expect(slotAt(rows, 1, 60)).toBe(2)
    expect(slotAt(rows, 1, 999)).toBe(3)
    expect(slotAt(rows, 1, -999)).toBe(0)
  })
  it('keeps its neighbour when the queue changed during the drag', () => {
    // Dropped behind b; meanwhile a started to play and e was added.
    expect(placeAfterDrag(q('b', 'c', 'd', 'e'), ['a', 'b', 'd', 'c'], 'd')).toBe(1)
    expect(placeAfterDrag(q('b', 'c'), ['a', 'c', 'b'], 'c')).toBe(0)
    expect(placeAfterDrag(q('b'), ['c', 'b'], 'c')).toBeNull()
  })
})
