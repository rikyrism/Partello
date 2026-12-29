// Phones and tablets: everything that is not pressed all the time, behind one
// button with words next to the icons. Touch screens do not get the browser's
// own video controls (a second set of buttons over ours), so what only those
// could do, subtitles and AirPlay, is here too.

import { useEffect, useState, type ReactNode } from 'react'
import { Airplay, Captions, Ellipsis, PictureInPicture2 } from 'lucide-react'
import { IconButton } from '../../components/Button'
import { usePopover } from '../../components/usePopover'
import { cx } from '../../lib/format'
import { useT } from '../../i18n'
import { useToast } from '../../components/Toast'
import { canFloat, float } from './pictureInPicture'

export interface MenuAction {
  icon: ReactNode
  label: string
  disabled?: boolean
  onSelect: () => void
  /** Keeps the menu open, for things pressed several times. */
  stay?: boolean
}

type AirPlayVideo = HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }

export function MoreMenu({
  actions,
  getVideo,
  extra,
}: {
  actions: MenuAction[]
  getVideo: { current: HTMLVideoElement | null } | null
  /** Shown below the actions. */
  extra?: ReactNode
}) {
  const t = useT()
  const toast = useToast()
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  // Read when the menu opens: the element lives as long as the player.
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const airplay = (video as AirPlayVideo | null)?.webkitShowPlaybackTargetPicker
  const openFloating = async (v: HTMLVideoElement) => {
    if (!(await float(v))) toast(t('The small window did not open. Start the film first, then try again.'), 'error')
  }
  const all: MenuAction[] = [
    ...(video && canFloat(video)
      ? [
          {
            icon: <PictureInPicture2 className="size-[18px]" />,
            label: t('Keep watching in other apps'),
            onSelect: () => void openFloating(video),
          },
        ]
      : []),
    ...actions,
    ...(video && airplay
      ? [{ icon: <Airplay className="size-[18px]" />, label: t('Play on a TV (AirPlay)'), onSelect: () => airplay.call(video) }]
      : []),
  ]
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <IconButton ref={button} size="sm" label={t('More')} active={open} aria-expanded={open} onClick={() => {
          setVideo(getVideo?.current ?? null)
          setOpen(!open)
        }}>
        <Ellipsis className="size-5" />
      </IconButton>
      {open && (
        <div
          role="group"
          aria-label={t('More')}
          className="pop-in absolute right-0 bottom-full z-40 mb-2 max-h-[60dvh] w-[min(17rem,80vw)] overflow-y-auto rounded-2xl border border-room-line bg-panel p-2 text-room-ink shadow-pop"
        >
          {all.map((a) => (
            <button
              key={a.label}
              type="button"
              disabled={a.disabled}
              onClick={() => {
                a.onSelect()
                if (!a.stay) setOpen(false)
              }}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[0.9375rem] font-semibold hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-40"
            >
              <span className="shrink-0 text-room-muted" aria-hidden="true">
                {a.icon}
              </span>
              {a.label}
            </button>
          ))}
          {video && <SubtitleChoice video={video} />}
          {extra && <div className="px-3 py-1.5">{extra}</div>}
        </div>
      )}
    </div>
  )
}

/** Which subtitle file shows on this device, or none. */
function SubtitleChoice({ video }: { video: HTMLVideoElement }) {
  const t = useT()
  const [, refresh] = useState(0)
  useEffect(() => {
    const changed = () => refresh((n) => n + 1)
    const list = video.textTracks
    for (const e of ['change', 'addtrack', 'removetrack']) list.addEventListener(e, changed)
    return () => {
      for (const e of ['change', 'addtrack', 'removetrack']) list.removeEventListener(e, changed)
    }
  }, [video])
  const tracks = Array.from(video.textTracks)
  if (tracks.length === 0) return null
  const on = tracks.findIndex((track) => track.mode === 'showing')
  const pick = (index: number) => {
    tracks.forEach((track, i) => {
      track.mode = i === index ? 'showing' : 'disabled'
    })
    refresh((n) => n + 1)
  }
  return (
    <div className="px-3 pt-2 pb-1.5">
      <p className="flex items-center gap-3 text-[0.9375rem] font-semibold">
        <Captions className="size-[18px] shrink-0 text-room-muted" aria-hidden="true" />
        {t('Subtitles')}
      </p>
      <div className="flex flex-wrap gap-1.5 pt-2" role="group" aria-label={t('Subtitles')}>
        {[-1, ...tracks.keys()].map((i) => (
          <button
            key={i}
            type="button"
            aria-pressed={i === on}
            onClick={() => pick(i)}
            className={cx(
              'min-h-9 rounded-full px-3 text-small font-semibold focus-visible:outline-2 focus-visible:outline-brand',
              i === on ? 'bg-brand text-white' : 'bg-raised hover:bg-room-line',
            )}
          >
            {i < 0 ? t('Off') : tracks[i]!.label}
          </button>
        ))}
      </div>
    </div>
  )
}
