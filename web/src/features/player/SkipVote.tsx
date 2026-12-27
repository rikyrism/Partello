import { SkipForward } from 'lucide-react'
import { useController, useRoom } from '../../room/context'
import { cx } from '../../lib/format'
import { useT } from '../../i18n'

/** Majority of the people connected right now (mirrors the server rule). */
export function votesNeeded(connected: number): number {
  return Math.floor(connected / 2) + 1
}

/** For people who can't skip: ask the room. The video changes once most agree. */
export function SkipVoteButton() {
  const t = useT()
  const ctrl = useController()
  const itemId = useRoom((s) => (s.playback?.status === 'playing' || s.playback?.status === 'paused' ? (s.playback.item?.id ?? null) : null))
  const voters = useRoom((s) => s.skipVotes)
  const participants = useRoom((s) => s.participants)
  const selfId = useRoom((s) => s.selfId)

  const here = participants.filter((p) => p.connected)
  const count = voters.filter((v) => here.some((p) => p.id === v)).length
  const needed = votesNeeded(here.length)
  const mine = !!selfId && voters.includes(selfId)

  return (
    <button
      type="button"
      disabled={!itemId}
      aria-pressed={mine}
      onClick={() => itemId && ctrl.skipVote(itemId, !mine)}
      title={t('The video is skipped when most people here vote for it')}
      className={cx(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-small font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40',
        mine ? 'bg-brand text-white' : 'text-room-muted hover:bg-raised hover:text-room-ink',
      )}
    >
      <SkipForward className="size-4" aria-hidden="true" />
      <span className="max-sm:sr-only">{mine ? t('Voted to skip') : t('Vote to skip')}</span>
      {count > 0 && <span className="tabular">{t('{n} of {max}', { n: count, max: needed })}</span>}
    </button>
  )
}
