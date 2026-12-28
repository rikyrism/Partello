import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { E2EBadge } from '../../components/E2EBadge'
import { ArrowRight, Captions, Check, Film, Mic, MicOff, Pause, Play, Plus, Send, Volume2 } from 'lucide-react'
import { ApiError } from '../../lib/api'
import { cx } from '../../lib/format'
import { Wordmark } from '../../components/Wordmark'
import { Button } from '../../components/Button'
import { FriendFace, HelloBubble, WavingFriends } from '../../components/Doodles'
import { useCreateRoom } from './useCreateRoom'
import { reducedMotion, useInView } from './motion'
import { shortTitle, still } from './genres'
import { usePicks } from './trending'
import { msg, useT } from '../../i18n'

const delay = (i: number) => ({ '--i': i }) as CSSProperties
const softAvatar = (hue: number) => ({
  background: `hsl(${hue} 85% 92%)`,
  color: `hsl(${hue} 60% 30%)`,
})

function SectionHead({ id, title, body, className }: { id: string; title: string; body?: string; className?: string }) {
  return (
    <div className={cx('max-w-[40rem]', className)}>
      <h2 id={id} className="display text-heading sm:text-[2.5rem]" data-reveal>
        {title}
      </h2>
      {body && (
        <p className="mt-4 text-lead text-muted" data-reveal style={delay(1)}>
          {body}
        </p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- showcase

const SYNC_TABS = [
  {
    id: 'pause',
    label: msg('Pause'),
    body: msg('When the host pauses, every screen in the room stops on the same frame. Nobody hears the punchline first.'),
  },
  {
    id: 'seek',
    label: msg('Seek'),
    body: msg('Skip back to replay a scene and everyone jumps with you, down to the second.'),
  },
  {
    id: 'late',
    label: msg('Late arrivals'),
    body: msg('Friends who open the link halfway through land on the exact moment everyone else is watching.'),
  },
] as const

export function Showcase() {
  const t = useT()
  const [tab, setTab] = useState<(typeof SYNC_TABS)[number]['id']>('pause')
  const active = SYNC_TABS.find((t) => t.id === tab)!
  const video = usePicks()?.featured[4]
  return (
    <section className="bg-surface px-5 pb-20 sm:px-8 lg:pb-28" aria-labelledby="showcase-title">
      <div className="mx-auto grid max-w-[1320px] items-center gap-10 rounded-[2rem] bg-paper p-4 shadow-soft sm:p-6 lg:grid-cols-2 lg:gap-14 lg:p-8">
        <figure className="relative m-0 aspect-video w-full overflow-hidden rounded-[1.25rem] bg-stage">
          {video && (
            <img
              key={`${tab}-${video.id}`}
              src={still(video)}
              alt={video.title}
              loading="lazy"
              className={cx('size-full object-cover', tab === 'seek' ? 'showcase-seek' : tab === 'late' ? 'showcase-late' : '')}
            />
          )}
          <figcaption className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full bg-paper/95 py-1.5 pr-4 pl-1.5 text-small font-semibold text-ink shadow-soft">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand text-white">
              {tab === 'pause' ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
            </span>
            <span className="tabular truncate">
              {tab === 'seek'
                ? t('jumped to 0:42 on every screen')
                : tab === 'late'
                  ? t('Molly joins at 1:24, on every screen')
                  : t('1:24 on every screen')}
            </span>
          </figcaption>
        </figure>
        <div className="px-2 pb-4 lg:px-0 lg:pb-0">
          <div role="tablist" aria-label={t('What stays in sync')} className="inline-flex flex-wrap gap-1 rounded-full bg-surface p-1">
            {SYNC_TABS.map((tabItem) => (
              <button
                key={tabItem.id}
                role="tab"
                aria-selected={tab === tabItem.id}
                onClick={() => setTab(tabItem.id)}
                className={cx(
                  'h-9 rounded-full px-4 text-small font-semibold transition-[background-color,color,box-shadow]',
                  tab === tabItem.id ? 'bg-paper text-ink shadow-soft' : 'text-muted hover:text-ink',
                )}
              >
                {t(tabItem.label)}
              </button>
            ))}
          </div>
          <h2 id="showcase-title" className="display mt-8 text-heading sm:text-[2.5rem]" data-reveal>
            {t('One remote, many sofas')}
          </h2>
          <p className="mt-4 max-w-[40ch] text-lead text-muted" role="tabpanel" aria-live="polite">
            {t(active.body)}
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href="#top"
              className="inline-flex h-11 items-center gap-2 rounded-full bg-brand px-5 font-semibold text-white shadow-soft transition-colors hover:bg-brand-deep"
            >
              {t('Create a room')} <ArrowRight className="size-4" aria-hidden="true" />
            </a>
            <a
              href={`#${EXACT_ID}`}
              onClick={(e) => {
                e.preventDefault()
                openQuestion(EXACT)
              }}
              className="inline-flex h-11 items-center rounded-full bg-raised px-5 font-semibold text-ink transition-colors hover:bg-room-line"
            >
              {t('How exact is it?')}
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- how it works

const ITINERARY: { stage: string; rows: [string, string][] }[] = [
  {
    stage: msg('Before'),
    rows: [
      [msg('Type your name'), msg('5 sec')],
      [msg('Press "Create a room"'), msg('1 click')],
    ],
  },
  {
    stage: msg('Invite'),
    rows: [
      [msg('Copy the invite link'), msg('1 click')],
      [msg('Friends open it and type a name'), msg('10 sec')],
    ],
  },
  {
    stage: msg('Showtime'),
    rows: [
      [msg('Paste a YouTube link in the queue'), msg('5 sec')],
      [msg('Join the call, talk while you watch'), msg('all night')],
    ],
  },
]

/** Three beats per step: first row, second row, on to the next step. */
const BEAT_MS = 1200
const BEATS = ITINERARY.length * 3
/** The last beat is held a little: everyone is watching. */
const HOLD_BEATS = 2

/** Plays the steps in a loop while the section is on screen; -1 stands still. */
function useBeat() {
  const [beat, setBeat] = useState(-1)
  const timer = useRef<ReturnType<typeof setInterval>>(undefined)
  const ref = useInView<HTMLOListElement>((visible) => {
    clearInterval(timer.current)
    if (visible && !reducedMotion()) timer.current = setInterval(() => setBeat((n) => (n + 1 >= BEATS + HOLD_BEATS ? -1 : n + 1)), BEAT_MS)
  })
  useEffect(() => () => clearInterval(timer.current), [])
  return { beat, ref }
}

export function Itinerary() {
  const t = useT()
  const { beat, ref } = useBeat()
  const together = beat >= BEATS - 1
  return (
    <section id="how" className="bg-paper px-5 py-20 sm:px-8 lg:py-28" aria-labelledby="how-title">
      <div className="mx-auto max-w-[1320px]">
        <SectionHead
          id="how-title"
          title={t('Under a minute to showtime')}
          body={t('No downloads, no accounts, no browser extension. A room is a link; whoever has it can sit down.')}
        />
        <ol ref={ref} className="mt-12 grid gap-8 lg:grid-cols-3 lg:gap-6">
          {ITINERARY.map((group, i) => {
            const now = beat - i * 3
            const active = now >= 0 && now < 2
            return (
              <li key={group.stage} className="flex flex-col" data-reveal style={delay(i)}>
                <div className="flex items-center gap-3">
                  <span
                    className={cx(
                      'step-dot grid size-11 shrink-0 place-items-center rounded-full bg-brand text-lead font-extrabold text-white shadow-[0_4px_12px_-2px_rgb(51_85_255/0.45)]',
                      (active || together) && 'is-active',
                    )}
                  >
                    {i + 1}
                  </span>
                  <h3 className="text-lead font-bold">{t(group.stage)}</h3>
                  {i < ITINERARY.length - 1 && (
                    <span className="relative ml-2 hidden h-0 flex-1 border-t-2 border-dashed border-room-line lg:block" aria-hidden="true">
                      <span className={cx('step-trail absolute inset-x-0 -top-0.5 border-t-2 border-dashed border-brand', now >= 2 && 'is-walked')} />
                      <span className={cx('step-walk absolute inset-x-0 bottom-0', now >= 2 && 'is-walked', now === 2 && 'is-walking')}>
                        <FriendFace className="absolute right-0 bottom-0 w-8" />
                      </span>
                    </span>
                  )}
                </div>
                <ul className="mt-4 flex-1 divide-y divide-line overflow-hidden rounded-[1.25rem] border border-line bg-surface">
                  {group.rows.map(([what, when], r) => (
                    <li key={what} className="relative flex items-baseline justify-between gap-4 px-5 py-3.5 text-base">
                      <span className={cx('step-fill absolute inset-0 bg-brand-soft', now >= r && 'is-done')} aria-hidden="true" />
                      <span className="relative">{t(what)}</span>
                      <span className="tabular relative shrink-0 text-small font-semibold text-brand">{t(when)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            )
          })}
        </ol>
        <p
          className="tabular mt-8 inline-flex items-center gap-3 rounded-full bg-brand-soft px-5 py-2.5 font-semibold text-brand-ink"
          data-reveal
        >
          {t('Everyone on the same frame')}
          <span className={cx('step-dot rounded-full bg-brand px-2.5 py-0.5 text-small text-white', together && 'is-active')}>
            {t('≈ 30 sec')}
          </span>
        </p>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- features

interface Feature {
  title: string
  body: string
  tint: string
  visual: ReactNode
}

const FEATURES: Feature[] = [
  {
    title: msg('The same frame on every screen'),
    body: msg(
      'The room keeps one clock. Your player checks it every half second and quietly catches up if your connection stutters, so nobody drifts ahead.',
    ),
    tint: 'bg-brand-soft',
    visual: <SyncVisual />,
  },
  {
    title: msg('A chat that belongs to the room'),
    body: msg(
      'Every room has its own chat, with a short history for people who join late. Messages arrive as they are sent, without a refresh.',
    ),
    tint: 'bg-surface',
    visual: <ChatVisual />,
  },
  {
    title: msg('Talk, or turn the camera on'),
    body: msg(
      'Join the call with one click. Microphone and camera only switch on when you ask, and audio and video go straight between browsers.',
    ),
    tint: 'bg-brand-soft',
    visual: <CallVisual />,
  },
  {
    title: msg('Your own videos, with subtitles'),
    body: msg(
      'Upload a film from your laptop with an SRT or ASS subtitle file, and it plays in sync for everyone. Each person turns subtitles on with CC, and the volume booster lifts quiet films.',
    ),
    tint: 'bg-surface',
    visual: <UploadVisual />,
  },
]

export function Sheets() {
  const t = useT()
  return (
    <section className="bg-paper px-5 pb-20 sm:px-8 lg:pb-28" aria-labelledby="sheets-title">
      <div className="mx-auto max-w-[1320px]">
        <SectionHead id="sheets-title" title={t('Movie night, sorted')} />
        <div className="mt-12 flex flex-col gap-16 lg:gap-24">
          {FEATURES.map((f, i) => (
            <article key={f.title} className="grid items-center gap-8 lg:grid-cols-12 lg:gap-12">
              <div className={cx('min-w-0 lg:col-span-5', i % 2 === 1 && 'lg:order-2 lg:col-start-8')} data-reveal>
                <h3 className="display text-heading">{t(f.title)}</h3>
                <p className="mt-4 max-w-[44ch] text-lead text-muted">{t(f.body)}</p>
              </div>
              <div
                className={cx('min-w-0 rounded-[1.75rem] p-4 sm:p-6 lg:col-span-7', f.tint, i % 2 === 1 && 'lg:order-1')}
                data-reveal
                style={delay(1)}
              >
                {f.visual}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

/** Three rooms, each with its own film: whoever is in one sees the same moment. */
const SYNC_ROOMS = [
  { who: 'Nita & Riky', from: 0 },
  { who: 'Molly & Sam', from: 47.3 },
  { who: 'Dewi & Bayu', from: 21.8 },
]
const SYNC_SPAN = 80

function SyncVisual() {
  const t = useT()
  const videos = usePicks()?.featured.slice(5, 8)
  const [clock, setClock] = useState(0)
  const running = useRef(false)
  const ref = useInView<HTMLDivElement>((v) => (running.current = v))

  useEffect(() => {
    if (reducedMotion()) return
    const id = setInterval(() => running.current && setClock((x) => x + 0.1), 100)
    return () => clearInterval(id)
  }, [])

  return (
    <div ref={ref} data-ui className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {SYNC_ROOMS.map(({ who, from }, i) => {
        const video = videos?.[i]
        const at = (from + clock) % SYNC_SPAN
        const time = 61.2 + at
        return (
          <div key={who} className="overflow-hidden rounded-2xl bg-paper">
            <div className="relative aspect-video overflow-hidden bg-stage">
              {video && (
                <img
                  src={still(video)}
                  alt={t('{names} at the same moment of {title}', { names: who, title: shortTitle(video.title) })}
                  className="drift absolute inset-0 size-full object-cover"
                  loading="lazy"
                />
              )}
            </div>
            <div className="mx-3 mt-3 h-1 overflow-hidden rounded-full bg-room-line">
              <div className="h-full origin-left rounded-full bg-brand" style={{ transform: `scaleX(${0.25 + (at / SYNC_SPAN) * 0.6})` }} />
            </div>
            <div className="tabular flex items-center justify-between gap-2 px-3 py-2.5 text-small">
              <span className="truncate font-semibold">{who}</span>
              <span className="font-bold text-brand">
                {Math.floor(time / 60)}:{(time % 60).toFixed(1).padStart(4, '0')}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function ChatVisual() {
  const t = useT()
  const msgs: [string, number, string][] = [
    ['Nita', 200, msg('who brought the snacks')],
    ['Riky', 30, msg('turn it up for this part')],
    ['Molly', 140, msg('go back to the good part?')],
    ['Nita', 200, msg('yes!!')],
  ]
  return (
    <div data-ui className="mx-auto flex max-w-md flex-col gap-2.5 rounded-2xl bg-paper p-4">
      {msgs.map(([who, hue, body], i) => (
        <div key={i} className="flex items-end gap-2" data-reveal style={delay(i + 1)}>
          <span className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-bold" style={softAvatar(hue)}>
            {who[0]}
          </span>
          <p className="rounded-2xl rounded-bl-md bg-surface px-3.5 py-2 text-base">
            <span className="block text-xs font-bold text-muted">{who}</span>
            {t(body)}
          </p>
        </div>
      ))}
      <div className="mt-2 flex h-11 items-center justify-between rounded-full border border-line px-4 text-base text-muted">
        {t('Message the room')} <Send className="size-4 text-brand" aria-hidden="true" />
      </div>
    </div>
  )
}

function CallVisual() {
  const t = useT()
  const people: [string, number, string, boolean][] = [
    ['Nita', 200, msg('Speaking'), true],
    ['Riky', 30, msg('Muted'), false],
    ['Molly', 140, msg('Speaking'), false],
  ]
  return (
    <div data-ui className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {people.map(([n, hue, state, speaking]) => (
          <div key={n} className={cx('flex flex-col items-center gap-3 rounded-2xl bg-paper px-4 py-6', speaking && 'speaking-ring')}>
            <span className="grid size-16 place-items-center rounded-full text-2xl font-bold" style={softAvatar(hue)}>
              {n[0]}
            </span>
            <span className="font-bold">{n}</span>
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-small font-semibold',
                state === 'Muted' ? 'bg-danger-soft text-danger-ink' : 'bg-brand-soft text-brand-ink',
              )}
            >
              {state === 'Muted' ? <MicOff className="size-3.5" aria-hidden="true" /> : <Mic className="size-3.5" aria-hidden="true" />}{' '}
              {t(state)}
            </span>
          </div>
        ))}
      </div>
      <E2EBadge className="self-center" />
    </div>
  )
}

function UploadVisual() {
  const t = useT()
  const files: [string, string, number][] = [
    ['Movie night.mkv', '2.1 GB', 100],
    ['Movie night.id.srt', '48 KB', 100],
  ]
  return (
    <div data-ui className="mx-auto flex max-w-md flex-col gap-3 rounded-2xl bg-paper p-4">
      <p className="text-small font-bold">{t('Play your own video')}</p>
      {files.map(([name, size, pct]) => (
        <div key={name} className="flex items-center gap-3 rounded-xl border border-line p-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
            {name.endsWith('.srt') ? <Captions className="size-4" aria-hidden="true" /> : <Film className="size-4" aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-small font-semibold">{name}</span>
            <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-raised">
              <span className="block h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
            </span>
          </span>
          <span className="tabular shrink-0 text-xs font-semibold text-muted">{size}</span>
        </div>
      ))}
      <div className="flex items-center gap-2 pt-1 text-small font-semibold">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-white">
          <Check className="size-3.5" aria-hidden="true" /> {t('Up next')}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-3 py-1.5">
          <Volume2 className="size-3.5" aria-hidden="true" /> 200%
        </span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- questions

const FAQ: [string, string][] = [
  [msg('Is Partello free?'), msg('Yes. Creating rooms, chatting and calling cost nothing, and there is no account to make.')],
  [msg('Do my friends need to sign up?'), msg('No. They open the invite link, type a name, and they are in.')],
  [
    msg('Which videos can we watch?'),
    msg(
      'Any YouTube video whose owner allows playing it on other sites (paste a normal, youtu.be or Shorts link), and videos you upload yourself, with subtitles if you like.',
    ),
  ],
  [
    msg('Why does a video refuse to play?'),
    msg(
      "Some owners block embedding, and private or removed videos can't play anywhere. Partello checks this when you add a link and tells you straight away.",
    ),
  ],
  [msg('How many people fit in a room?'), msg('Up to 16 people can watch together, and up to 8 can be in the call at once.')],
  [
    msg('Who controls playback?'),
    msg(
      'The host, by default. The host can let everyone play, pause and skip, or hand the host role to someone else. Everyone else can still vote to skip a video.',
    ),
  ],
  [
    msg('How exact is the sync?'),
    msg(
      'Usually within a second. Each player compares itself with the room clock twice a second and corrects drift; a very slow connection may lag briefly while it buffers.',
    ),
  ],
  [
    msg('Is the call private?'),
    msg(
      'Voice and camera travel directly between browsers, encrypted by WebRTC. Partello only passes along the messages needed to connect you.',
    ),
  ],
  [
    msg('What if my connection drops?'),
    msg('Partello reconnects by itself and puts you back at the right moment. You keep your seat for a few seconds while it does.'),
  ],
  [
    msg('Do you keep our chat?'),
    msg('A room keeps its recent messages so late arrivals can catch up. Some time after everyone has left, it is deleted with its chat, queue and films, unless the host keeps it.'),
  ],
  [msg('Does it work on phones?'), msg('Yes, in a current mobile browser. Some phones ask you to tap once before video plays with sound.')],
  [msg('Does Partello download videos?'), msg("Not from YouTube: those videos play in YouTube's own player, straight from YouTube. Films you upload are stored here for your room and deleted later.")],
]

/** The question other parts of the page link to. */
const EXACT = FAQ.findIndex(([q]) => q === 'How exact is the sync?')
const EXACT_ID = `faq-q-${EXACT}`
const OPEN_QUESTION = 'partello:open-question'

/** Opens one question and brings it into view. */
function openQuestion(index: number) {
  window.dispatchEvent(new CustomEvent(OPEN_QUESTION, { detail: index }))
}

export function Questions() {
  const t = useT()
  const [open, setOpen] = useState<number | null>(0)

  useEffect(() => {
    const onOpen = (e: Event) => {
      const index = (e as CustomEvent<number>).detail
      setOpen(index)
      const button = document.getElementById(`faq-q-${index}`)
      button?.focus({ preventScroll: true })
      // The middle of the screen, so the answers folding and unfolding around
      // it cannot push it out of view.
      button?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' })
    }
    window.addEventListener(OPEN_QUESTION, onOpen)
    return () => window.removeEventListener(OPEN_QUESTION, onOpen)
  }, [])
  return (
    <section id="questions" className="bg-surface px-5 py-20 sm:px-8 lg:py-28" aria-labelledby="faq-title">
      <div className="mx-auto grid max-w-[1320px] gap-10 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <h2 id="faq-title" className="display text-heading sm:text-[2.5rem]" data-reveal>
            {t('Good questions')}
          </h2>
          <HelloBubble className="mt-8 hidden w-36 lg:block" />
        </div>
        <ul className="flex flex-col gap-2 lg:col-span-8">
          {FAQ.map(([q, a], i) => {
            const expanded = open === i
            return (
              <li
                key={q}
                className={cx(
                  'rounded-2xl transition-[background-color,box-shadow] duration-300',
                  expanded ? 'bg-paper shadow-soft' : 'hover:bg-paper/70',
                )}
              >
                <h3 className="m-0">
                  <button
                    type="button"
                    id={`faq-q-${i}`}
                    aria-expanded={expanded}
                    aria-controls={`faq-a-${i}`}
                    onClick={() => setOpen(expanded ? null : i)}
                    className="flex w-full items-center justify-between gap-6 rounded-2xl px-5 py-4 text-left text-body font-semibold"
                  >
                    {t(q)}
                    <span
                      className={cx(
                        'grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,transform] duration-300',
                        expanded ? 'rotate-45 bg-brand text-white' : 'bg-paper text-brand',
                      )}
                    >
                      <Plus className="size-4" aria-hidden="true" />
                    </span>
                  </button>
                </h3>
                <div
                  id={`faq-a-${i}`}
                  role="region"
                  aria-labelledby={`faq-q-${i}`}
                  className={cx('faq-panel grid', expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
                >
                  <div className="overflow-hidden">
                    <p className={cx('max-w-[62ch] px-5 pb-5 text-base leading-[1.6] text-muted', !expanded && 'invisible')}>{t(a)}</p>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- closing call

export function ClosingCall() {
  const t = useT()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const create = useCreateRoom()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setError(t('Write your name first.'))
    setError(null)
    create.mutate({ name: name.trim() })
  }

  return (
    <section className="bg-paper px-5 py-20 sm:px-8 lg:py-28" aria-labelledby="cta-title">
      <div className="relative mx-auto grid max-w-[1320px] items-center gap-10 overflow-hidden rounded-[2rem] bg-brand px-6 py-12 text-white sm:px-12 lg:grid-cols-[1fr_auto] lg:py-16">
        <form onSubmit={submit} noValidate className="relative max-w-[36rem]">
          <h2 id="cta-title" className="display text-heading sm:text-[2.75rem]" data-reveal>
            {t('Start a room')}
          </h2>
          <p className="mt-4 text-lead text-white" role="status">
            {error ??
              (create.error instanceof ApiError
                ? create.error.message
                : t('We open your room and hand you the invite link. No account, nothing to install.'))}
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:gap-2 sm:rounded-full sm:bg-white sm:p-2">
            <label htmlFor="cta-name" className="sr-only">
              {t('Your name')}
            </label>
            <input
              id="cta-name"
              value={name}
              maxLength={32}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Your name')}
              className="h-13 min-w-0 rounded-full bg-white px-5 font-medium text-[#14172b] max-sm:focus:shadow-[0_0_0_4px_rgb(255_255_255/0.45)] sm:h-12 sm:flex-1 sm:px-4 placeholder:font-normal placeholder:text-[#5b6178] focus:outline-none sm:focus:shadow-[inset_0_0_0_2px_#3355ff]"
            />
            <Button type="submit" size="lg" className="sm:h-12 !bg-[#1a2a99] !text-white hover:!bg-[#14172b]" loading={create.isPending}>
              {t('Create a room')}
            </Button>
          </div>
        </form>
        <WavingFriends className="relative mx-auto w-56 lg:w-72" />
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- footer

export function Footer() {
  const t = useT()
  const picks = usePicks()
  return (
    <footer className="border-t border-line bg-surface px-5 pt-14 pb-8 sm:px-8">
      <div className="mx-auto max-w-[1320px]">
        <div className="grid gap-10 lg:grid-cols-[1.2fr_3fr]">
          <div>
            <Wordmark className="text-lead" />
            <p className="mt-3 max-w-[30ch] text-base text-muted">{t('Free, no sign-up')}</p>
          </div>
          <div className="grid grid-cols-2 gap-8 text-base md:grid-cols-3">
            <FooterCol title={t('Watch')}>
              <a href="#top">{t('Create a room')}</a>
              <a href="#genres">{t('Pick a genre')}</a>
              <a href="#how">{t('How it works')}</a>
              <a href="#questions">{t('Questions')}</a>
            </FooterCol>
            <FooterCol title={t('Developers')}>
              <Link to="/developers">{t('API guide')}</Link>
              <Link to="/developers#key">{t('Get an API key')}</Link>
              <a href="/api/openapi.yaml">{t('OpenAPI spec')}</a>
            </FooterCol>
            <FooterCol title={t('Videos shown')}>
              {picks?.featured
                .filter((v, i, all) => all.findIndex((o) => shortTitle(o.title) === shortTitle(v.title)) === i)
                .map((v) => (
                  <a key={v.id} href={`https://www.youtube.com/watch?v=${v.id}`} className="break-words">
                    {shortTitle(v.title)} · {v.channel}
                  </a>
                ))}
              <span>{t('Thumbnails served by YouTube')}</span>
            </FooterCol>
          </div>
        </div>
        <p className="mt-12 border-t border-line pt-6 text-small text-muted">
          {t(
            "Partello is not affiliated with YouTube. Videos play in YouTube's official player and follow its terms. Video thumbnails belong to their owners.",
          )}
        </p>
      </div>
    </footer>
  )
}

function FooterCol({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 [&>a]:text-muted [&>a:hover]:text-ink [&>span]:text-muted">
      <p className="font-bold text-ink">{title}</p>
      {children}
    </div>
  )
}
