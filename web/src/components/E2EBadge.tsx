import { Lock } from 'lucide-react'
import { useT } from '../i18n'
import { cx } from '../lib/format'
import { IconButton } from './Button'
import { usePopover } from './usePopover'

/**
 * Honest privacy note for calls only: WebRTC media is encrypted between the
 * browsers (DTLS-SRTP), so the server never sees it. Chat and uploads pass
 * through the server, so they are not described as end-to-end. A small lock
 * that explains itself when pressed.
 */
export function E2EBadge({ className }: { className?: string }) {
  const t = useT()
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  return (
    <div ref={root} className={cx('relative', className)} onKeyDown={onKeyDown}>
      <IconButton
        ref={button}
        size="sm"
        label={t('Peer-to-peer calls are end-to-end encrypted')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-mint-ink"
      >
        <Lock className="size-4" />
      </IconButton>
      {open && (
        <div
          role="status"
          className="pop-in absolute right-0 bottom-full z-40 mb-2 w-64 rounded-2xl border border-room-line bg-panel p-3.5 text-small text-room-ink shadow-pop"
        >
          <p className="font-semibold text-mint-ink">{t('Peer-to-peer calls are end-to-end encrypted')}</p>
          <p className="pt-1 text-room-muted">
            {t(
              'Voice and video go straight between browsers, encrypted by WebRTC (DTLS-SRTP). The Partello server cannot hear or see them. Chat is not included.',
            )}
          </p>
        </div>
      )}
    </div>
  )
}
