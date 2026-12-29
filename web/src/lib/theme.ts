// Light (the default) or dark. The choice lives in localStorage; it is written
// as `data-theme` on <html>, which swaps the colour tokens in index.css.

import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'partello:theme'

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    // Older versions could follow the system: keep what those people were seeing.
    if (saved === 'system') {
      const seen = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      save(seen)
      return seen
    }
    return saved === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

function save(theme: Theme) {
  try {
    if (theme === 'light') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    // Not remembered; the theme still applies for this visit.
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121316' : '#ffffff')
}

let running: ViewTransition | null = null

/**
 * The new theme opens as a circle from the pressed button (see `theme-reveal`
 * in index.css). Browsers without view transitions change at once.
 */
function change(from: Element) {
  const root = document.documentElement
  if (root.dataset.theme === chosen() || !document.startViewTransition || document.visibilityState === 'hidden') return apply(chosen())

  const box = from.getBoundingClientRect()
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  // A little past the farthest corner: a phone's address bar can shift the picture.
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 100
  root.style.setProperty('--reveal-x', `${x}px`)
  root.style.setProperty('--reveal-y', `${y}px`)
  root.style.setProperty('--reveal-r', `${reach}px`)
  root.dataset.themeChange = ''
  const transition = document.startViewTransition(() => {
    // Colours with a transition of their own would trail behind the circle.
    root.classList.add('theme-swap')
    // The latest choice, should another press have come in between.
    apply(chosen())
    void getComputedStyle(document.body).color
    root.classList.remove('theme-swap')
  })
  running = transition
  // Rejected when a newer change takes over or the tab is hidden; the theme is applied either way.
  transition.ready.catch(() => undefined)
  const done = () => {
    if (running !== transition) return
    running = null
    delete root.dataset.themeChange
    for (const name of ['x', 'y', 'r']) root.style.removeProperty(`--reveal-${name}`)
  }
  transition.finished.then(done, done)
}

/**
 * While the circle grows the browser gives every click to <html>. Such a click
 * ends the animation and goes to what is under it, so a quick second press counts.
 */
function passOn(e: MouseEvent) {
  if (!running || e.target !== document.documentElement) return
  running.skipTransition()
  const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('button, a, input, textarea, select, label')
  under?.focus({ preventScroll: true })
  under?.click()
}

/** Call once before the first render so the page never flashes the wrong theme. */
export function initTheme() {
  apply(chosen())
  document.addEventListener('click', passOn)
}

// One choice for the page: every switch on it shows the same.
let current: Theme | null = null
const chosen = () => (current ??= readTheme())
const watchers = new Set<() => void>()
const subscribe = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** `from` is the button that was pressed. */
function setTheme(theme: Theme, from: Element) {
  current = theme
  save(theme)
  watchers.forEach((fn) => fn())
  change(from)
}

export function useTheme() {
  return [useSyncExternalStore(subscribe, chosen), setTheme] as const
}
