import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

/** Whether a CSS media query matches, updated live. False where matchMedia is missing. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia?.(query)
      list?.addEventListener('change', onChange)
      return () => list?.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false, () => false)
}

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'password', 'tel', 'number'])

const typing = () => {
  const el = document.activeElement
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type)) || (el instanceof HTMLElement && el.isContentEditable)
}

/**
 * The visible height of the window on touch devices, or null where CSS is
 * enough. Browsers inside other apps (WhatsApp, Instagram) on iPhone keep an
 * old `dvh` after their toolbar folds away or the keyboard closes, which left
 * an empty strip under the room; the window itself reports the right height.
 */
export function useVisibleHeight(): number | null {
  const touch = useMedia('(pointer: coarse)')
  const [height, setHeight] = useState<number | null>(null)

  useEffect(() => {
    if (!touch) return
    const vv = window.visualViewport
    let timer: ReturnType<typeof setTimeout> | undefined
    const measure = () => {
      // Zoomed in, the visible part says nothing about the window.
      if (typing() || (vv && Math.abs(vv.scale - 1) > 0.02)) return
      setHeight(Math.round(Math.max(window.innerHeight, vv?.height ?? 0)))
      if (window.scrollY !== 0) window.scrollTo(0, 0)
    }
    // Toolbars and the keyboard slide away; the last size counts.
    const later = () => {
      measure()
      clearTimeout(timer)
      timer = setTimeout(measure, 350)
    }
    later()
    const windowEvents = ['resize', 'orientationchange', 'pageshow'] as const
    for (const e of windowEvents) window.addEventListener(e, later)
    vv?.addEventListener('resize', later)
    document.addEventListener('focusout', later)
    document.addEventListener('visibilitychange', later)
    return () => {
      clearTimeout(timer)
      for (const e of windowEvents) window.removeEventListener(e, later)
      vv?.removeEventListener('resize', later)
      document.removeEventListener('focusout', later)
      document.removeEventListener('visibilitychange', later)
    }
  }, [touch])

  return touch ? height : null
}

/**
 * The height left above the on-screen keyboard while someone types on a
 * touch device, or null when no keyboard is up. iOS never shrinks the layout
 * viewport for the keyboard (it scrolls the page instead), so the room sizes
 * itself to this and keeps the page pinned to the top.
 */
export function useSoftKeyboard(): number | null {
  const touch = useMedia('(pointer: coarse)')
  const [height, setHeight] = useState<number | null>(null)

  useEffect(() => {
    const vv = window.visualViewport
    if (!touch || !vv) return
    const update = () => {
      if (!typing()) return setHeight(null)
      setHeight(Math.round(vv.height))
      if (window.scrollY !== 0) window.scrollTo(0, 0)
    }
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [touch])

  return touch ? height : null
}
