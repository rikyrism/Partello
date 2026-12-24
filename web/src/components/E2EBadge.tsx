import { Lock } from 'lucide-react'
import { useT } from '../i18n'
import { cx } from '../lib/format'

/**
 * Honest privacy note for calls only: WebRTC media is encrypted between the
 * browsers (DTLS-SRTP), so the server never sees it. Chat and uploads pass
 * through the server, so they are not described as end-to-end.
 */
export function E2EBadge({ className }: { className?: string }) {
  const t = useT()
  const detail = t(
    'Voice and video go straight between browsers, encrypted by WebRTC (DTLS-SRTP). The Partello server cannot hear or see them. Chat is not included.',
  )
  return (
    <p
      title={detail}
      className={cx(
        'inline-flex w-fit items-center gap-1.5 rounded-full bg-mint-soft px-3 py-1 text-xs font-semibold text-mint-ink',
        className,
      )}
    >
      <Lock className="size-3.5" aria-hidden="true" />
      {t('Peer-to-peer calls are end-to-end encrypted')}
      <span className="sr-only">. {detail}</span>
    </p>
  )
}
