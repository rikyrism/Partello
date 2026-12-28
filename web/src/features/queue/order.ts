// Where a row ends up when the queue is put in order by hand.

/** The list with one entry moved to `to` (counted without it, as the server does). */
export function moved<T extends { id: string }>(list: T[], id: string, to: number): T[] {
  const entry = list.find((i) => i.id === id)
  if (!entry) return list
  const rest = list.filter((i) => i.id !== id)
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, entry)
  return rest
}

/** The place under a row dragged `by` pixels: it takes a place once its edge passes the middle of the row there. */
export function slotAt(rows: { top: number; height: number }[], from: number, by: number): number {
  const own = rows[from]!
  const top = own.top + by
  const bottom = top + own.height
  let to = from
  while (to < rows.length - 1 && bottom > rows[to + 1]!.top + rows[to + 1]!.height / 2) to++
  while (to > 0 && top < rows[to - 1]!.top + rows[to - 1]!.height / 2) to--
  return to
}

/**
 * The queue may have changed during the drag. The row goes right behind the
 * one it was dropped after, or null when it is gone itself.
 */
export function placeAfterDrag(queue: { id: string }[], order: string[], id: string): number | null {
  if (!queue.some((i) => i.id === id)) return null
  const rest = queue.filter((i) => i.id !== id).map((i) => i.id)
  for (let i = order.indexOf(id) - 1; i >= 0; i--) {
    const at = rest.indexOf(order[i]!)
    if (at >= 0) return at + 1
  }
  return 0
}
