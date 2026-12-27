import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

/**
 * A small panel opened by a button: closes on Esc, on a click elsewhere, and
 * when a click goes into the YouTube frame (seen here as the window losing focus).
 */
export function usePopover() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onBlur = () => setOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [open])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !open) return
    // Esc closes the panel, not theater mode around it.
    e.stopPropagation()
    setOpen(false)
    button.current?.focus()
  }

  return { open, setOpen, root, button, onKeyDown }
}
