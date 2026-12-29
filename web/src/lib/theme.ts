// Light (the default), dark, or follow the system. The choice lives in localStorage; the
// resolved theme is written as `data-theme` on <html>, which swaps the colour
// tokens in index.css.

import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'system' | 'light' | 'dark'

const KEY = 'partello:theme'
// Some environments (tests, very old browsers) have no matchMedia: treat as light.
const media = () =>
  typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null

function readChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'dark' || v === 'system' ? v : 'light'
  } catch {
    return 'light'
  }
}

const isDark = (choice: ThemeChoice) => choice === 'dark' || (choice === 'system' && !!media()?.matches)

function apply(choice: ThemeChoice) {
  const dark = isDark(choice)
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12142a' : '#ffffff')
}

let running: ViewTransition | null = null

/**
 * The new theme opens as a circle from the button that chose it, or fades in
 * when no button did (see `theme-reveal` in index.css). Browsers without view
 * transitions change at once.
 */
function change(from?: Element) {
  const root = document.documentElement
  const same = root.dataset.theme === (isDark(chosen()) ? 'dark' : 'light')
  if (same || !document.startViewTransition || document.visibilityState === 'hidden') return apply(chosen())

  const box = from?.getBoundingClientRect()
  if (box) {
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    // A little past the farthest corner: a phone's address bar can shift the picture.
    const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 100
    root.style.setProperty('--reveal-x', `${x}px`)
    root.style.setProperty('--reveal-y', `${y}px`)
    root.style.setProperty('--reveal-r', `${reach}px`)
  }
  root.dataset.themeChange = box ? 'reveal' : 'fade'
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
  media()?.addEventListener('change', () => {
    if (chosen() === 'system') change()
  })
}

// One choice for the page: every switch on it shows the same.
let current: ThemeChoice | null = null
const chosen = () => (current ??= readChoice())
const watchers = new Set<() => void>()
const subscribe = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** `from` is the button that was pressed. */
function setTheme(choice: ThemeChoice, from?: Element) {
  current = choice
  try {
    if (choice === 'light') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {
    // Not remembered; the theme still applies for this visit.
  }
  watchers.forEach((fn) => fn())
  change(from)
}

export function useTheme() {
  return [useSyncExternalStore(subscribe, chosen), setTheme] as const
}
