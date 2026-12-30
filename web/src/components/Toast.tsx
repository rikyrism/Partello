import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cx } from '../lib/format'
import { translate } from '../i18n'

type Tone = 'info' | 'error'
export interface ToastAction {
  label: string
  onClick: () => void
  /** What it acts on: two messages with the same words but another subject both show. */
  about?: string
  /** Stays until it is used or dismissed. */
  stay?: boolean
}
interface Toast {
  id: number
  message: string
  tone: Tone
  action?: ToastAction
}

const ToastContext = createContext<(message: string, tone?: Tone, action?: ToastAction) => void>(() => {})

export function useToast() {
  return useContext(ToastContext)
}

/** In full screen the browser shows only what is inside that element. */
function useFullscreenElement(): Element | null {
  const [element, setElement] = useState<Element | null>(null)
  useEffect(() => {
    const onChange = () => setElement(document.fullscreenElement ?? null)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  return element
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const seq = useRef(0)
  const fullscreen = useFullscreenElement()

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])

  const push = useCallback(
    (message: string, tone: Tone = 'info', action?: ToastAction) => {
      seq.current += 1
      const id = seq.current
      // Collapse identical messages fired in quick succession.
      setToasts((t) => (t.some((x) => x.message === message && x.action?.about === action?.about) ? t : [...t.filter((x) => x.action?.stay), ...t.filter((x) => !x.action?.stay).slice(-3), { id, message, tone, action }]))
      if (!action?.stay) setTimeout(() => dismiss(id), action ? 12_000 : tone === 'error' ? 6000 : 3500)
    },
    [dismiss],
  )

  // Under the header: at the bottom they would cover the player's buttons
  // and the chat box.
  const list = (
    <div
      className="pointer-events-none fixed inset-x-0 top-16 z-50 flex flex-col items-center gap-2 px-4"
      aria-live="polite"
      role="status"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            'pop-in pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl px-4 py-3 text-[0.9375rem] font-medium shadow-pop',
            t.tone === 'error' ? 'bg-danger text-white' : 'bg-ink text-paper',
          )}
        >
          <span className="min-w-0 flex-1 break-words">{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="min-h-9 shrink-0 rounded-full bg-brand px-4 text-small font-bold text-white transition-colors hover:bg-brand-deep"
              onClick={() => {
                dismiss(t.id)
                t.action!.onClick()
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="-m-1 p-1 opacity-70 hover:opacity-100" aria-label={translate('Dismiss')} onClick={() => dismiss(t.id)}>
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  )

  return (
    <ToastContext.Provider value={push}>
      {children}
      {fullscreen ? createPortal(list, fullscreen) : list}
    </ToastContext.Provider>
  )
}
