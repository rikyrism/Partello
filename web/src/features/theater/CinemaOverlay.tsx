import { useEffect, useRef, useState } from 'react'
import { Minimize, Popcorn } from 'lucide-react'
import { useRoom } from '../../room/context'
import type { MessageEntry } from '../../room/store'
import { personStyle } from '../../lib/format'
import { IconButton } from '../../components/Button'
import { useT } from '../../i18n'

/** How long a chat message stays on screen in cinema mode. */
const SHOW_MS = 6000
const MAX_SHOWN = 3

interface Shown {
  key: string
  name: string
  id: string
  body: string
  at: number
}

/**
 * Cinema mode: only the film. No panels, no bars; a new chat message shows up
 * for a few seconds in the corner and fades away, and floating reactions
 * still come through. Leaving is one button (top right, fades in on hover)
 * or Esc.
 */
export function CinemaOverlay({ onExit }: { onExit: () => void }) {
  const t = useT()
  const selfId = useRoom((s) => s.selfId)
  const chat = useRoom((s) => s.chat)
  const [shown, setShown] = useState<Shown[]>([])
  // Messages already in the room when cinema mode started are not replayed.
  const seen = useRef<Set<string> | null>(null)

  useEffect(() => {
    const messages = chat.filter((e): e is MessageEntry => e.kind === 'message')
    const keys = messages.map((e) => e.message.nonce ?? e.message.id)
    if (!seen.current) {
      seen.current = new Set(keys)
      return
    }
    const fresh: Shown[] = []
    messages.forEach((e, i) => {
      const key = keys[i]!
      if (seen.current!.has(key)) return
      seen.current!.add(key)
      fresh.push({
        key,
        id: e.message.participant_id,
        name: e.message.participant_id === selfId ? t('You') : e.message.display_name,
        body: e.message.body,
        at: Date.now(),
      })
    })
    if (fresh.length) setShown((s) => [...s, ...fresh].slice(-MAX_SHOWN))
  }, [chat, selfId, t])

  useEffect(() => {
    if (!shown.length) return
    const next = Math.min(...shown.map((m) => m.at)) + SHOW_MS - Date.now()
    const id = setTimeout(() => setShown((s) => s.filter((m) => Date.now() - m.at < SHOW_MS)), Math.max(0, next))
    return () => clearTimeout(id)
  }, [shown])

  return (
    <div className="pointer-events-none absolute inset-0">
      {/* A soft vignette makes the room feel dark around the picture. */}
      <div className="absolute inset-0 shadow-[inset_0_0_120px_40px_rgb(0_0_0/0.55)]" aria-hidden="true" />
      <div className="group pointer-events-auto absolute top-0 right-0 flex h-20 w-64 items-start justify-end p-3">
        <button
          type="button"
          onClick={onExit}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-black/70 px-4 text-small font-semibold text-white opacity-60 backdrop-blur-sm transition-opacity focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
        >
          <Minimize className="size-4" aria-hidden="true" />
          {t('Leave cinema mode')}
        </button>
      </div>
      <ol
        className="absolute bottom-20 left-3 flex w-[min(90%,22rem)] flex-col items-start gap-1.5 sm:left-5"
        aria-label={t('Recent messages')}
        aria-live="polite"
      >
        {shown.map((m) => (
          <li
            key={m.key}
            className="cinema-bubble rounded-2xl bg-black/55 px-3.5 py-1.5 text-[0.9375rem] leading-snug text-white backdrop-blur-sm"
          >
            <span className="person-ink-on-video font-semibold" style={personStyle(m.id)}>
              {m.name}
            </span>{' '}
            <span className="break-words">{m.body}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** Toggle for cinema mode, next to the theater button. */
export function CinemaButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const t = useT()
  return (
    <IconButton size="sm" label={on ? t('Leave cinema mode') : t('Cinema mode: only the film, chat pops up briefly')} active={on} onClick={onToggle}>
      <Popcorn className="size-[18px]" />
    </IconButton>
  )
}
