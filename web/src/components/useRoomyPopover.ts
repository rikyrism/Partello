import { useEffect, useState, type CSSProperties } from 'react'
import { usePopover } from './usePopover'

const GAP = 8
/** Above the button when this much fits there, else wherever there is more room. */
const ENOUGH = 420

function beside(button: HTMLElement, side: 'left' | 'right', width: number): CSSProperties {
  const at = button.getBoundingClientRect()
  const above = at.top - 2 * GAP
  const below = window.innerHeight - at.bottom - 2 * GAP
  const up = above >= ENOUGH || above >= below
  const widest = window.innerWidth - 2 * GAP
  const start = side === 'left' ? at.left : window.innerWidth - at.right
  return {
    position: 'fixed',
    width: Math.min(width, widest),
    [side]: Math.max(GAP, Math.min(start, window.innerWidth - GAP - Math.min(width, widest))),
    ...(up ? { bottom: window.innerHeight - at.top + GAP } : { top: at.bottom + GAP }),
    maxHeight: up ? above : below,
    overflowY: 'auto',
  }
}

/**
 * A popover for taller panels: it floats over the page, so the player's rounded
 * box does not cut it off, and opens to the side with room for it.
 */
export function useRoomyPopover(side: 'left' | 'right', width: number) {
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  const [style, setStyle] = useState<CSSProperties>({})

  useEffect(() => {
    if (!open) return
    // It would stay behind when its button moves away.
    const onScroll = (e: Event) => {
      if (!root.current?.contains(e.target as Node) && (e.target as Node).contains(root.current)) setOpen(false)
    }
    const onResize = () => setOpen(false)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, root, setOpen])

  const toggle = () => {
    if (!open && button.current) setStyle(beside(button.current, side, width))
    setOpen(!open)
  }
  return { open, setOpen, toggle, style, root, button, onKeyDown }
}
