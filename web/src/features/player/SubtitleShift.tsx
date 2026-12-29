// The host's buttons to move the subtitles in time, for everyone.

import { useEffect, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { IconButton } from '../../components/Button'
import { useT } from '../../i18n'
import { useController, useRoom } from '../../room/context'

const STEP = 0.25
const MAX = 600
/** Several presses in a row are sent as one change. */
const SEND_MS = 250
/** By then the room has answered. */
const ANSWER_MS = 2000

export function SubtitleShift({ itemId }: { itemId: string }) {
  const t = useT()
  const ctrl = useController()
  const room = useRoom((s) => s.playback?.subtitle_shift ?? 0)
  const [draft, setDraft] = useState<number | null>(null)
  const shift = draft ?? room

  useEffect(() => {
    if (draft == null) return
    const send = setTimeout(() => ctrl.shiftSubtitles(itemId, draft), SEND_MS)
    const done = setTimeout(() => setDraft(null), ANSWER_MS)
    return () => {
      clearTimeout(send)
      clearTimeout(done)
    }
  }, [draft, itemId, ctrl])

  const to = (seconds: number) => setDraft(Math.min(MAX, Math.max(-MAX, seconds)))
  return (
    <div role="group" aria-label={t('Subtitle timing for everyone')} className="flex w-max items-center gap-1 rounded-full bg-raised">
      <IconButton size="sm" label={t('Subtitles earlier')} onClick={() => to(shift - STEP)}>
        <Minus className="size-4" />
      </IconButton>
      <button
        type="button"
        disabled={!shift}
        title={shift ? t('Back to the original timing') : undefined}
        onClick={() => to(0)}
        className="tabular min-h-9 rounded-full px-1 text-small font-semibold enabled:hover:underline focus-visible:outline-2 focus-visible:outline-brand"
      >
        {t('Subtitles')} {shift ? `${shift > 0 ? '+' : '−'}${Math.abs(shift)}` : ''}
      </button>
      <IconButton size="sm" label={t('Subtitles later')} onClick={() => to(shift + STEP)}>
        <Plus className="size-4" />
      </IconButton>
    </div>
  )
}
