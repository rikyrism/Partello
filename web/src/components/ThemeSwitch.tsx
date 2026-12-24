import { Monitor, Moon, Sun } from 'lucide-react'
import { useT } from '../i18n'
import { cx } from '../lib/format'
import { useTheme, type ThemeChoice } from '../lib/theme'

const ORDER: ThemeChoice[] = ['light', 'dark', 'system']

/** One round button that cycles light → dark → automatic. Light is the default. */
export function ThemeSwitch({ className }: { className?: string }) {
  const t = useT()
  const [choice, setChoice] = useTheme()
  const label = choice === 'system' ? t('Theme: automatic') : choice === 'light' ? t('Theme: light') : t('Theme: dark')
  const Icon = choice === 'system' ? Monitor : choice === 'light' ? Sun : Moon
  return (
    <button
      type="button"
      onClick={() => setChoice(ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length]!)}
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
