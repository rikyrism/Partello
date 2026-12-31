import { Languages } from 'lucide-react'
import { usePopover } from '../../components/usePopover'
import { htmlLang, useT, type Lang } from '../../i18n'
import { cx } from '../../lib/format'

const NAMES: [Lang, string][] = [
  ['id', 'Indonesia'],
  ['en', 'English'],
  ['zh', '中文'],
]

/** Into which language this device translates the line being sung. */
export function TranslationMenu({ target, onPick }: { target: Lang | 'off'; onPick: (target: Lang | 'off') => void }) {
  const t = useT()
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  const on = target !== 'off'
  const option = (value: Lang | 'off', name: string) => (
    <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2.5" lang={value === 'off' ? undefined : htmlLang(value)}>
      <input type="radio" name="jam-translation" checked={target === value} onChange={() => onPick(value)} className="size-4 accent-brand" />
      {name}
    </label>
  )
  return (
    <div ref={root} onKeyDown={onKeyDown} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={t('Translation')}
        title={t('Translation')}
        onClick={() => setOpen(!open)}
        className={cx(
          'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-small font-semibold transition-colors',
          on ? 'bg-brand-soft text-brand-ink' : 'bg-raised text-room-ink hover:bg-room-line',
        )}
      >
        <Languages className="size-[18px]" aria-hidden="true" />
        {on && <span className="uppercase">{target}</span>}
      </button>
      {open && (
        <div className="jam-menu pop-in absolute left-0 z-40 w-[min(16rem,calc(100vw-2rem))] rounded-2xl border border-room-line bg-panel p-4 text-room-ink shadow-pop">
          <fieldset>
            <legend className="pb-2 font-semibold">{t('Translation')}</legend>
            {option('off', t('Off'))}
            {NAMES.map(([lang, name]) => option(lang, name))}
          </fieldset>
          <p className="pt-2 text-small text-room-muted">{t('Shown under the line being sung, only on this device. Made by AI, so it can be a little off.')}</p>
        </div>
      )}
    </div>
  )
}
