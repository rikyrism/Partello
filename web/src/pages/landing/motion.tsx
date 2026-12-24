// Motion helpers for the landing page. Everything stands still under
// `prefers-reduced-motion`, and content is always visible without JS.

import { useEffect, useRef } from 'react'

export const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Runs children only while visible (saves CPU for off-screen loops). */
export function useInView<T extends HTMLElement>(onChange: (visible: boolean) => void) {
  const ref = useRef<T>(null)
  const cb = useRef(onChange)
  useEffect(() => {
    cb.current = onChange
  }, [onChange])
  useEffect(() => {
    const el = ref.current
    if (!el || !('IntersectionObserver' in window)) return
    const io = new IntersectionObserver(([e]) => cb.current(!!e?.isIntersecting), { threshold: 0.15 })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return ref
}
