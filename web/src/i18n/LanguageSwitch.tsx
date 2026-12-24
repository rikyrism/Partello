import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { cx } from '../lib/format'
import { htmlLang, useI18n, type Lang } from '.'

// Flags are drawn here: emoji flags show as two letters on Windows.
function FlagGB() {
  return (
    <svg viewBox="0 0 60 30" aria-hidden="true" className="size-full" preserveAspectRatio="xMidYMid slice">
      <clipPath id="gb-t">
        <path d="M30 15h30v15zv15H0zH0V0zV0h30z" />
      </clipPath>
      <path d="M0 0v30h60V0z" fill="#012169" />
      <path d="M0 0l60 30m0-30L0 30" stroke="#fff" strokeWidth="6" />
      <path d="M0 0l60 30m0-30L0 30" clipPath="url(#gb-t)" stroke="#C8102E" strokeWidth="4" />
      <path d="M30 0v30M0 15h60" stroke="#fff" strokeWidth="10" />
      <path d="M30 0v30M0 15h60" stroke="#C8102E" strokeWidth="6" />
    </svg>
  )
}

function FlagID() {
  return (
    <svg viewBox="0 0 3 2" aria-hidden="true" className="size-full" preserveAspectRatio="none">
      <path d="M0 0h3v1H0z" fill="#E70011" />
      <path d="M0 1h3v1H0z" fill="#fff" />
    </svg>
  )
}

function FlagCN() {
  return (
    <svg viewBox="0 0 30 20" aria-hidden="true" className="size-full" preserveAspectRatio="xMidYMid slice">
      <path d="M0 0h30v20H0z" fill="#EE1C25" />
      <path d="M5 2l1.18 3.62H10L6.91 7.86l1.18 3.62L5 9.24l-3.09 2.24 1.18-3.62L0 5.62h3.82z" fill="#FFFF00" transform="translate(0 1)" />
      <g fill="#FFFF00">
        <circle cx="10" cy="2.2" r=".8" />
        <circle cx="12" cy="4.2" r=".8" />
        <circle cx="12" cy="7.2" r=".8" />
        <circle cx="10" cy="9.2" r=".8" />
      </g>
    </svg>
  )
}

const LANGS: {
  id: Lang
  label: string
  name: string
  Flag: () => React.JSX.Element
}[] = [
  { id: 'en', label: 'EN', name: 'English', Flag: FlagGB },
  { id: 'id', label: 'ID', name: 'Bahasa Indonesia', Flag: FlagID },
  { id: 'zh', label: '中文', name: '简体中文', Flag: FlagCN },
]

function Flag({ lang }: { lang: (typeof LANGS)[number] }) {
  return (
    <span className="inline-block h-3.5 w-5 shrink-0 overflow-hidden rounded-[3px] ring-1 ring-black/10">
      <lang.Flag />
    </span>
  )
}

/** Language picker: a flag button that opens a short menu (English, Indonesian, Chinese). */
// `tone` is accepted for older call sites; every bar is light now.
export function LanguageSwitch({ className }: { tone?: 'dark' | 'light'; className?: string }) {
  const { lang, setLang } = useI18n()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const items = useRef<(HTMLButtonElement | null)[]>([])
  const menuId = useId()
  const current = LANGS.find((l) => l.id === lang) ?? LANGS[0]!

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    // Focus the chosen language when the menu opens.
    items.current[LANGS.indexOf(current)]?.focus()
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open, current])

  const choose = (l: Lang) => {
    setLang(l)
    setOpen(false)
    button.current?.focus()
  }

  const onMenuKey = (e: KeyboardEvent) => {
    const at = items.current.indexOf(document.activeElement as HTMLButtonElement)
    const move = (to: number) => {
      e.preventDefault()
      items.current[(to + LANGS.length) % LANGS.length]?.focus()
    }
    if (e.key === 'ArrowDown') move(at + 1)
    else if (e.key === 'ArrowUp') move(at - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(LANGS.length - 1)
    else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') {
        e.preventDefault()
        button.current?.focus()
      }
      setOpen(false)
    }
  }

  return (
    <div ref={root} className={cx('relative shrink-0', className)}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Language / Bahasa / 语言: ${current.name}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className={cx(
          'inline-flex h-9 items-center gap-2 rounded-full pr-2.5 pl-3 text-small font-bold text-ink transition-colors',
          open ? 'bg-line' : 'bg-raised hover:bg-line',
        )}
      >
        <Flag lang={current} />
        <span lang={htmlLang(current.id)}>{current.label}</span>
        <ChevronDown className={cx('size-3.5 text-muted transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Language / Bahasa / 语言"
          onKeyDown={onMenuKey}
          className="pop-in absolute right-0 top-full z-50 mt-2 flex w-52 flex-col gap-0.5 rounded-2xl border border-line bg-paper p-1.5 shadow-pop"
        >
          {LANGS.map((l, i) => {
            const active = l.id === lang
            return (
              <button
                key={l.id}
                ref={(el) => {
                  items.current[i] = el
                }}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                lang={htmlLang(l.id)}
                onClick={() => choose(l.id)}
                className={cx(
                  'flex h-10 items-center gap-3 rounded-xl px-3 text-left text-small font-semibold text-ink outline-offset-[-2px] transition-colors',
                  active ? 'bg-brand-soft' : 'hover:bg-raised focus-visible:bg-raised',
                )}
              >
                <Flag lang={l} />
                <span className="flex-1">{l.name}</span>
                {active && <Check className="size-4 text-brand" aria-hidden="true" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
