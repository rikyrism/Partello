import { useT } from '../i18n'
import { cx, initials, personStyle } from '../lib/format'
import type { QueueItem } from '../realtime/protocol'
import { useRoom } from '../room/context'

/** The first song of a room is added before anyone has an id. */
const NOBODY = '00000000-0000-0000-0000-000000000000'

/** Who added a video or song: their initials and name, in their own colour. `sentence` spells it out. */
export function AddedBy({ item, sentence = false, className }: { item: QueueItem; sentence?: boolean; className?: string }) {
  const t = useT()
  const id = useRoom((s) => (item.added_by === NOBODY ? s.participants.find((p) => p.display_name === item.added_by_name)?.id : undefined)) ?? item.added_by
  const text = t('added by {name}', { name: item.added_by_name })
  return (
    <p className={cx('flex min-w-0 items-center gap-[0.4em]', className)} style={personStyle(id)} title={text}>
      <span aria-hidden="true" className="added-by-badge">
        {initials(item.added_by_name)}
      </span>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className={cx('person-ink min-w-0 font-semibold', sentence ? 'line-clamp-2' : 'truncate')}>
        {sentence ? text : item.added_by_name}
      </span>
    </p>
  )
}
