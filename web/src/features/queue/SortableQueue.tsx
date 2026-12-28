// "Up next", put in order by hand: drag a row by its three stripes, or focus
// them and use the arrow keys. Rows move to their place instead of jumping, so
// everyone can follow what changed.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { Menu } from 'lucide-react'
import { useT } from '../../i18n'
import { cx } from '../../lib/format'
import type { QueueItem } from '../../realtime/protocol'
import { useController, useRoom, useSelf } from '../../room/context'
import { moved, placeAfterDrag, slotAt } from './order'

const MOVE_MS = 220
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** Arrow keys may repeat quickly: only the last place is sent. */
const KEY_WAIT_MS = 300
/** If the room doesn't answer, its own order is shown again. */
const ANSWER_MS = 3000
/** Near the edge of the list it scrolls along (pixels). */
const EDGE = 48

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Whoever the host lets: only the host (and people given control), or everyone. */
function useCanReorder(): boolean {
  const self = useSelf()
  const mode = useRoom((s) => s.room?.settings.order_mode)
  return !!self && (self.is_host || !!self.can_control || mode === 'everyone')
}

interface Drag {
  id: string
  /** The rows as they were when it began. */
  rows: { id: string; el: HTMLElement; top: number; height: number }[]
  from: number
  to: number
  startY: number
  y: number
  scroller: HTMLElement | null
  startScroll: number
  frame: number
}

/** Gives the rows back to the stylesheet. */
function release(d: Drag) {
  cancelAnimationFrame(d.frame)
  for (const { el } of d.rows) {
    el.style.transform = ''
    el.style.transition = ''
  }
}

export function SortableQueue({ queue, row }: { queue: QueueItem[]; row: (item: QueueItem, handle: ReactNode) => ReactNode }) {
  const t = useT()
  const ctrl = useController()
  const allowed = useCanReorder() && queue.length > 1
  const list = useRef<HTMLOListElement>(null)
  const drag = useRef<Drag | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  /** What the list showed when the drag began: it holds still meanwhile. */
  const [held, setHeld] = useState<QueueItem[] | null>(null)
  /** Moved here, not confirmed by the room yet. */
  const [wish, setWish] = useState<{
    id: string
    to: number
    seen: QueueItem[]
  } | null>(null)
  const [said, setSaid] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusId = useRef<string | null>(null)
  const settled = useRef(false)

  const open = wish && wish.seen === queue ? wish : null
  const shown = useMemo(() => held ?? (open ? moved(queue, open.id, open.to) : queue), [held, open, queue])

  useEffect(() => {
    if (!wish) return
    const id = setTimeout(() => setWish(null), ANSWER_MS)
    return () => clearTimeout(id)
  }, [wish])

  // Rows glide from where they were to where they are now.
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const before = tops.current
    const now = new Map<string, number>()
    const still = settled.current || lessMotion()
    settled.current = false
    for (const el of list.current?.children ?? []) {
      if (!(el instanceof HTMLElement)) continue
      const id = el.dataset.id!
      now.set(id, el.offsetTop)
      const was = before.get(id)
      if (was !== undefined && was !== el.offsetTop && !still) {
        el.animate([{ transform: `translateY(${was - el.offsetTop}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE })
      }
    }
    tops.current = now
    if (focusId.current) {
      list.current?.querySelector<HTMLElement>(`[data-id="${focusId.current}"] [data-grip]`)?.focus()
      focusId.current = null
    }
  }, [shown])

  /** Puts every row where it would be if the finger let go now. */
  const paint = useCallback(() => {
    const d = drag.current
    if (!d) return
    const own = d.rows[d.from]!
    const last = d.rows[d.rows.length - 1]!
    const hand = d.y - d.startY + (d.scroller ? d.scroller.scrollTop - d.startScroll : 0)
    // The row stays inside the list.
    const by = Math.max(d.rows[0]!.top - own.top, Math.min(last.top + last.height - own.top - own.height, hand))
    d.to = slotAt(d.rows, d.from, by)
    own.el.style.transform = `translateY(${by}px)`
    const gap = d.rows.length > 1 ? d.rows[1]!.top - d.rows[0]!.top - d.rows[0]!.height : 0
    d.rows.forEach((r, i) => {
      if (i === d.from) return
      const shift = i > d.from && i <= d.to ? -1 : i < d.from && i >= d.to ? 1 : 0
      r.el.style.transform = shift ? `translateY(${shift * (own.height + gap)}px)` : ''
    })
  }, [])

  const clear = useCallback(() => {
    const d = drag.current
    if (!d) return
    release(d)
    drag.current = null
    setDragged(null)
    setHeld(null)
  }, [])
  useEffect(() => clear, [clear])

  const start = (e: PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || drag.current || !list.current) return
    clearTimeout(timer.current)
    const rows = [...list.current.children].map((el) => ({
      id: (el as HTMLElement).dataset.id!,
      el: el as HTMLElement,
      top: (el as HTMLElement).offsetTop,
      height: (el as HTMLElement).offsetHeight,
    }))
    const from = rows.findIndex((r) => r.id === id)
    if (from < 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const scroller = list.current.closest<HTMLElement>('[data-queue-scroll]')
    const d: Drag = {
      id,
      rows,
      from,
      to: from,
      startY: e.clientY,
      y: e.clientY,
      scroller,
      startScroll: scroller?.scrollTop ?? 0,
      frame: 0,
    }
    const ease = lessMotion() ? '' : `transform ${MOVE_MS}ms ${EASE}`
    rows.forEach((r, i) => i !== from && (r.el.style.transition = ease))
    drag.current = d
    setDragged(id)
    setHeld(shown)
    let last = 0
    const scroll = (now: number) => {
      if (drag.current !== d) return
      const box = scroller?.getBoundingClientRect()
      if (scroller && box) {
        const over = d.y < box.top + EDGE ? d.y - box.top - EDGE : d.y > box.bottom - EDGE ? d.y - box.bottom + EDGE : 0
        if (over) {
          scroller.scrollTop += (Math.max(-EDGE, Math.min(EDGE, over)) / EDGE) * 0.6 * (last ? Math.min(50, now - last) : 0)
          paint()
        }
      }
      last = now
      d.frame = requestAnimationFrame(scroll)
    }
    d.frame = requestAnimationFrame(scroll)
  }

  const drop = () => {
    const d = drag.current
    if (!d) return
    if (d.to !== d.from) {
      const order = moved(d.rows, d.id, d.to).map((r) => r.id)
      const to = placeAfterDrag(queue, order, d.id)
      if (to !== null) {
        // The others are in place already; only the dropped row still moves.
        settled.current = true
        const { el } = d.rows[d.from]!
        const was = el.getBoundingClientRect().top
        setWish({ id: d.id, to, seen: queue })
        ctrl.queueMove(d.id, to)
        if (!lessMotion()) {
          requestAnimationFrame(() => {
            const by = was - el.getBoundingClientRect().top
            el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE })
          })
        }
        announce(d.id, to)
      }
    }
    clear()
  }

  const announce = (id: string, to: number) => {
    const item = queue.find((i) => i.id === id)
    if (item)
      setSaid(
        t('{title}: place {n} of {total}', {
          title: item.title,
          n: to + 1,
          total: queue.length,
        }),
      )
  }

  const onKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.key === 'Escape' && drag.current) {
      e.stopPropagation()
      return clear()
    }
    if (drag.current) return
    const at = shown.findIndex((i) => i.id === id)
    const to = {
      ArrowUp: at - 1,
      ArrowDown: at + 1,
      Home: 0,
      End: shown.length - 1,
    }[e.key]
    if (to === undefined) return
    e.preventDefault()
    if (to < 0 || to >= shown.length || to === at) return
    focusId.current = id
    setWish({ id, to, seen: queue })
    announce(id, to)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => ctrl.queueMove(id, to), KEY_WAIT_MS)
  }

  return (
    <>
      <ol ref={list} className="relative flex flex-col gap-2">
        {shown.map((item) => (
          <li key={item.id} data-id={item.id} className={cx('queue-row', dragged === item.id && 'is-dragged')}>
            {row(
              item,
              allowed ? (
                <button
                  type="button"
                  data-grip
                  aria-label={t('Move "{title}"', { title: item.title })}
                  aria-describedby="queue-order-hint"
                  title={t('Drag to change the order')}
                  className="queue-grip"
                  onPointerDown={(e) => start(e, item.id)}
                  onPointerMove={(e) => {
                    if (drag.current?.id !== item.id) return
                    drag.current.y = e.clientY
                    paint()
                  }}
                  onPointerUp={drop}
                  onPointerCancel={clear}
                  onLostPointerCapture={clear}
                  onKeyDown={(e) => onKey(e, item.id)}
                >
                  <Menu className="size-5" aria-hidden="true" />
                </button>
              ) : null,
            )}
          </li>
        ))}
      </ol>
      {allowed && (
        <p id="queue-order-hint" className="sr-only">
          {t('Drag, or use the arrow keys, to change the order.')}
        </p>
      )}
      <p className="sr-only" role="status">
        {said}
      </p>
    </>
  )
}
