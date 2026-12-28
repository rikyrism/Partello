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

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && !!media()?.matches)
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12142a' : '#ffffff')
}

/** Call once before the first render so the page never flashes the wrong theme. */
export function initTheme() {
  apply(readChoice())
  media()?.addEventListener('change', () => {
    if (readChoice() === 'system') apply('system')
  })
}

// One choice for the page: every switch on it shows the same.
let current: ThemeChoice | null = null
const watchers = new Set<() => void>()
const subscribe = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

function setTheme(choice: ThemeChoice) {
  current = choice
  apply(choice)
  try {
    if (choice === 'light') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch {
    // Not remembered; the theme still applies for this visit.
  }
  watchers.forEach((fn) => fn())
}

export function useTheme() {
  return [useSyncExternalStore(subscribe, () => (current ??= readChoice())), setTheme] as const
}
