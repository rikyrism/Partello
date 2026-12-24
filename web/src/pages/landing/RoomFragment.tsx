// A real-size fragment of the Partello room, built in HTML (no screenshots,
// no device frame). The stills are videos trending on YouTube today (or
// built-in trailers), credited in the footer. Names in it are sample content.

import { useEffect, useState } from 'react'
import { Link2, Mic, MicOff, Pause, SkipForward } from 'lucide-react'
import { cx, formatTime } from '../../lib/format'
import { msg, useT } from '../../i18n'
import { shortTitle, still, type GenreVideo } from './genres'
import { usePicks } from './trending'

// Built-in trailers' real lengths, for when a video's length is unknown.
const FALLBACK_SECONDS = [151, 118, 142]

/** The three hero stills and where the fake room is in each. */
function heroStills(featured: GenreVideo[]) {
  return featured.slice(0, 3).map((v, i) => {
    const length = v.duration ?? FALLBACK_SECONDS[i]!
    return { src: still(v), title: shortTitle(v.title), time: formatTime(length * (0.3 + i * 0.2)), length: formatTime(length) }
  })
}

/** Slow crossfade between stills; pauses when the tab is hidden, static under reduced motion. */
function useCrossfade(count: number, holdMs = 5600) {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let id: ReturnType<typeof setInterval> | undefined
    const start = () => {
      clearInterval(id)
      id = setInterval(() => setIndex((i) => (i + 1) % count), holdMs)
    }
    const onVis = () => (document.hidden ? clearInterval(id) : start())
    start()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [count, holdMs])
  return index
}

const CHAT = [
  { who: 'Nita', hue: 200, body: msg('this part gets me every time'), at: '21:04' },
  { who: 'Riky', hue: 30, body: msg('pause, getting snacks'), at: '21:05' },
  { who: 'Molly', hue: 140, body: msg('paused for everyone, go'), at: '21:05' },
  { who: 'Nita', hue: 200, body: msg('back. play!'), at: '21:07' },
]

const softAvatar = (hue: number) => ({ background: `hsl(${hue} 85% 92%)`, color: `hsl(${hue} 60% 30%)` })

export function RoomFragment({ className }: { className?: string }) {
  const t = useT()
  const featured = usePicks()?.featured
  const stills = featured ? heroStills(featured) : []
  const upNext = featured?.[3]
  const index = useCrossfade(3)
  const current = stills[index]

  return (
    <div data-ui className={cx('flex size-full flex-col bg-room text-room-ink select-none', className)} aria-hidden="true">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-room-line bg-panel px-4">
        <span className="font-bold">{t('Movie night')}</span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-mint-soft px-2 py-0.5 text-xs font-semibold text-mint-ink">
          <span className="size-1.5 rounded-full bg-mint" /> {t('Live')}
        </span>
        <span className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full bg-brand px-3 text-small font-semibold text-white">
          <Link2 className="size-3.5" /> {t('Invite')}
        </span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 md:grid-cols-[1fr_15rem]">
        <div className="flex min-h-0 flex-col gap-3">
          <div className="overflow-hidden rounded-xl bg-stage">
            <div className="relative aspect-video w-full overflow-hidden">
              {stills.map((s, i) => (
                <img
                  key={s.src}
                  src={s.src}
                  alt=""
                  className={cx(
                    'drift absolute inset-0 size-full object-cover transition-opacity duration-[1600ms] ease-in-out',
                    i === index ? 'opacity-100' : 'opacity-0',
                  )}
                />
              ))}
            </div>
            <div className="flex items-center gap-3 px-3 py-2 text-white">
              <Pause className="size-4 shrink-0" />
              <span className="tabular text-xs text-white/75">{current ? `${current.time} / ${current.length}` : '0:00 / 0:00'}</span>
              <span className="relative h-1 flex-1 rounded-full bg-white/20">
                <span
                  className="absolute inset-y-0 left-0 rounded-full bg-white transition-[width] duration-[1600ms]"
                  style={{ width: `${18 + index * 27}%` }}
                />
              </span>
              <SkipForward className="size-4 shrink-0" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            {[
              { n: 'Nita', hue: 200, speaking: true },
              { n: 'Riky', hue: 30, muted: true },
              { n: 'Molly', hue: 140 },
            ].map((p) => (
              <span
                key={p.n}
                className={cx(
                  'inline-flex items-center gap-2 rounded-full border bg-panel py-1 pr-3 pl-1 text-small font-semibold',
                  p.speaking ? 'border-brand' : 'border-room-line',
                )}
              >
                <span className="grid size-7 place-items-center rounded-full text-xs font-bold" style={softAvatar(p.hue)}>
                  {p.n[0]}
                </span>
                {p.n}
                {p.muted ? (
                  <MicOff className="size-3.5 text-danger" />
                ) : (
                  <Mic className={cx('size-3.5', p.speaking ? 'text-brand' : 'text-room-muted')} />
                )}
              </span>
            ))}
          </div>
          {current && <p className="truncate px-1 text-small font-semibold">{current.title}</p>}
          {upNext && (
            <div className="mt-auto flex items-center gap-3 rounded-xl border border-room-line bg-panel p-2">
              <img src={still(upNext, 'mq')} alt="" className="aspect-video w-20 shrink-0 rounded-lg object-cover" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-room-muted">{t('Up next')}</span>
                <span className="block truncate text-small font-semibold">{shortTitle(upNext.title)}</span>
              </span>
            </div>
          )}
        </div>

        <div className="hidden min-h-0 flex-col overflow-hidden rounded-xl border border-room-line bg-panel md:flex">
          <div className="flex shrink-0 gap-1 border-b border-room-line p-1.5 text-xs font-semibold">
            <span className="flex-1 rounded-full bg-brand-soft py-1.5 text-center text-brand">{t('Chat')}</span>
            <span className="flex-1 py-1.5 text-center text-room-muted">{t('Queue')}</span>
            <span className="flex-1 py-1.5 text-center text-room-muted">{t('People')}</span>
          </div>
          <ol className="flex min-h-0 flex-1 flex-col justify-end gap-2.5 overflow-hidden p-3">
            <li className="text-center text-xs text-room-muted">{t('{name} paused for everyone', { name: 'Molly' })}</li>
            {CHAT.map((m, i) => (
              <li key={i} className="flex gap-2">
                <span className="grid size-6 shrink-0 place-items-center rounded-full text-[0.6875rem] font-bold" style={softAvatar(m.hue)}>
                  {m.who[0]}
                </span>
                <span className="min-w-0">
                  <span className="text-xs font-bold">{m.who}</span>{' '}
                  <span className="tabular text-[0.6875rem] text-room-muted">{m.at}</span>
                  <span className="block text-small leading-snug">{t(m.body)}</span>
                </span>
              </li>
            ))}
          </ol>
          <div className="m-2 flex h-9 shrink-0 items-center rounded-full bg-raised px-3 text-xs text-room-muted">
            {t('Message the room')}
          </div>
        </div>
      </div>
    </div>
  )
}
