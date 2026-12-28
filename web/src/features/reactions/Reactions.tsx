import { useEffect, useRef, useState } from 'react'
import { Pin, SmilePlus } from 'lucide-react'
import { IconButton } from '../../components/Button'
import { usePopover } from '../../components/usePopover'
import { expectedPosition } from '../player/syncMath'
import { useController, useRoom } from '../../room/context'
import { REACTIONS } from '../../realtime/protocol'
import { cx, formatTime } from '../../lib/format'
import { useT } from '../../i18n'

interface Floating {
  key: number
  emoji: string
  name: string
  /** Horizontal start, percent of the player width. */
  x: number
  /** Small sideways sway so a burst does not stack in one column. */
  sway: number
}

const SHOW_MS = 2600
const MAX_ON_SCREEN = 24

/** Emoji drifting up over the video. Never takes clicks away from the player. */
export function ReactionOverlay() {
  const ctrl = useController()
  const [items, setItems] = useState<Floating[]>([])
  const seq = useRef(0)

  useEffect(
    () =>
      ctrl.onReaction((participantId, emoji) => {
        const state = ctrl.store.getState()
        const person = state.participants.find((p) => p.id === participantId)
        const key = ++seq.current
        const item: Floating = {
          key,
          emoji,
          name: participantId === state.selfId ? '' : (person?.display_name ?? ''),
          x: 6 + Math.random() * 80,
          sway: Math.round((Math.random() - 0.5) * 60),
        }
        setItems((list) => [...list.slice(-(MAX_ON_SCREEN - 1)), item])
        setTimeout(() => setItems((list) => list.filter((i) => i.key !== key)), SHOW_MS)
      }),
    [ctrl],
  )

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {items.map((i) => (
        <span
          key={i.key}
          className="reaction-float absolute bottom-3 flex flex-col items-center"
          style={{ left: `${i.x}%`, ['--sway' as string]: `${i.sway}px` }}
        >
          <span className="text-[clamp(1.75rem,4vw,2.75rem)] leading-none">{i.emoji}</span>
          {i.name && <span className="max-w-28 truncate rounded-full bg-black/60 px-2 text-xs font-semibold text-white">{i.name}</span>}
        </span>
      ))}
    </div>
  )
}

/**
 * One button that opens the emoji and "mark this moment". It stays open while
 * tapping, so a burst of reactions is easy; clicking elsewhere or Esc closes it.
 */
export function ReactionPicker({ className }: { className?: string }) {
  const t = useT()
  const ctrl = useController()
  const connected = useRoom((s) => s.status === 'open')
  // A live stream has no moment to come back to.
  const hasVideo = useRoom(
    (s) => (s.playback?.status === 'playing' || s.playback?.status === 'paused') && (!s.liveItem || s.liveItem !== s.playback.item?.id),
  )
  const { open, setOpen, root, button, onKeyDown } = usePopover()

  // Posts "📌 12:45" in the chat; anyone who controls playback can click it.
  const mark = () => {
    const playback = ctrl.store.getState().playback
    if (playback) ctrl.sendChat(`📌 ${formatTime(expectedPosition(playback, ctrl.clock.now()))}`)
    setOpen(false)
  }

  return (
    <div ref={root} className={cx('relative', className)} onKeyDown={onKeyDown}>
      <IconButton ref={button} label={t('React')} size="sm" active={open} aria-expanded={open} onClick={() => setOpen(!open)}>
        <SmilePlus className="size-[18px]" />
      </IconButton>
      {open && (
        <div
          role="group"
          aria-label={t('React')}
          className="pop-in absolute right-0 bottom-full z-40 mb-2 w-52 rounded-2xl border border-room-line bg-panel p-2 text-room-ink shadow-pop"
        >
          <div className="grid grid-cols-4">
            {REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                disabled={!connected}
                onClick={() => ctrl.react(emoji)}
                aria-label={t('React with {emoji}', { emoji })}
                className="grid h-11 place-items-center rounded-xl text-xl transition-[transform,background-color] hover:bg-raised active:scale-90 focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40"
              >
                {emoji}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!connected || !hasVideo}
            onClick={mark}
            className="mt-1 flex min-h-10 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-small font-semibold hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40"
          >
            <Pin className="size-4 shrink-0 text-room-muted" aria-hidden="true" />
            {t('Mark this moment in the chat')}
          </button>
        </div>
      )}
    </div>
  )
}
