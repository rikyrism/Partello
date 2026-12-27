import { cx } from '../lib/format'

/**
 * The Partello mark: a blue speech bubble with a play button in it, watching
 * and talking in one shape. `LogoMark` alone is the app icon.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cx('shrink-0', className ?? 'size-[1.25em]')} aria-hidden="true">
      <path d="M8 3h16a6 6 0 0 1 6 6v10a6 6 0 0 1-6 6h-9.2l-5.6 4.4A1 1 0 0 1 7.6 28.6V25A6 6 0 0 1 2 19V9a6 6 0 0 1 6-6z" fill="var(--color-brand)" />
      <path d="M13 9.6v8.8a1 1 0 0 0 1.5.86l7.3-4.4a1 1 0 0 0 0-1.72l-7.3-4.4A1 1 0 0 0 13 9.6z" fill="#fff" />
      <circle cx="25.5" cy="7.5" r="3" fill="var(--color-sun)" stroke="#fff" strokeWidth="1.6" />
    </svg>
  )
}

export function Wordmark({ className, mark = true }: { className?: string; mark?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-2 font-extrabold tracking-[-0.03em]', className)}>
      {mark && <LogoMark />}
      <span>Partello</span>
    </span>
  )
}
