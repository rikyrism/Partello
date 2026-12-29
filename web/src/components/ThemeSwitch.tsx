import { Moon, Sun } from 'lucide-react'
import { useT } from '../i18n'
import { cx } from '../lib/format'
import { useTheme } from '../lib/theme'

/** The same choice written out, for a panel with room for it. */
export function ThemePicker() {
  const t = useT()
  const [choice, setChoice] = useTheme()
  const options = [
    ['light', t('Light'), Sun],
    ['dark', t('Dark'), Moon],
  ] as const
  return (
    <div role="group" aria-label={t('Theme')} className="flex gap-1 rounded-full bg-raised p-1">
      {options.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          aria-pressed={choice === id}
          onClick={(e) => setChoice(id, e.currentTarget)}
          className={cx(
            'inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-small font-semibold transition-colors',
            choice === id ? 'bg-panel text-room-ink shadow-soft' : 'text-room-muted hover:text-room-ink',
          )}
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  )
}

/** One round button that switches between light and dark. Light is the default. */
export function ThemeSwitch({ className }: { className?: string }) {
  const t = useT()
  const [choice, setChoice] = useTheme()
  const label = choice === 'light' ? t('Theme: light') : t('Theme: dark')
  const Icon = choice === 'light' ? Sun : Moon
  return (
    <button
      type="button"
      onClick={(e) => setChoice(choice === 'light' ? 'dark' : 'light', e.currentTarget)}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-raised text-ink transition-[background-color,transform] hover:bg-room-line active:scale-[0.94]',
        className,
      )}
    >
      <Icon className="size-[18px]" aria-hidden="true" />
    </button>
  )
}
