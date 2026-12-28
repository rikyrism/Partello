import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Link2, Lock, LogOut, MessageSquare, ListVideo, MonitorPlay, Music, Settings, Users, WifiOff } from 'lucide-react'
import { useController, useRoom, useSelf } from '../room/context'
import { SyncedPlayer } from '../features/player/SyncedPlayer'
import { MusicStage } from '../features/music/MusicStage'
import { ChatPanel } from '../features/chat/ChatPanel'
import { QueuePanel } from '../features/queue/QueuePanel'
import { PeoplePanel } from '../features/people/PeoplePanel'
import { CallControls, CallStage, useCallStageShown } from '../features/call/CallStage'
import { TheaterOverlay } from '../features/theater/TheaterOverlay'
import { CinemaOverlay } from '../features/theater/CinemaOverlay'
import { NotifyButton } from '../features/notify/NotifyButton'
import { useChatNotifications } from '../features/chat/useChatNotifications'
import { useCall } from '../features/call/CallProvider'
import { Avatar } from '../components/Avatar'
import { Button, IconButton, Spinner } from '../components/Button'
import { useToast } from '../components/Toast'
import { CouchFriends, JamFriends } from '../components/Doodles'
import { loadYouTubeApi } from '../features/player/youtubeApi'
import { LogoMark } from '../components/Wordmark'
import { api, ApiError } from '../lib/api'
import { cx } from '../lib/format'
import { storage } from '../lib/storage'
import { useMedia, useSoftKeyboard, useVisibleHeight } from '../lib/viewport'
import { InviteDialog } from '../features/invite/InviteDialog'
import type { ControlMode, QueueMode, RoomInfo, RoomMode, RoomModes } from '../realtime/protocol'
import { translate, useT } from '../i18n'
import { ThemeSwitch } from '../components/ThemeSwitch'
import { LanguageSwitch } from '../i18n/LanguageSwitch'

type Tab = 'chat' | 'queue' | 'people'

export function RoomLayout({ onLeave, preview }: { onLeave: () => void; /** What the invite link says, known before the connection. */ preview?: RoomInfo }) {
  const t = useT()
  const live = useRoom((s) => s.room)
  const room = live ?? preview ?? null
  const synced = useRoom((s) => s.synced)
  const call = useCall()
  const [tab, setTab] = useState<Tab>('chat')
  // Two columns from 1024px (laptops, iPad landscape); one column below,
  // where the video stays put and only the panel underneath scrolls.
  const wide = useMedia('(min-width: 1024px)')
  const [sideOpen, setSideOpen] = useState(true)
  const sideShown = !wide || sideOpen
  const unread = useUnread(tab === 'chat' && sideShown)
  useChatNotifications(tab === 'chat' && sideShown)
  const queueLen = useRoom((s) => s.queue.length)
  const hasVideo = useRoom((s) => !!s.playback?.item && s.playback.status !== 'idle')
  // A phone on its side has no room for anything but the video.
  const phoneLandscape = useMedia('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)')
  const music = room?.settings.mode === 'music'
  // Adding songs is what people come for in a jam session.
  const [wasMusic, setWasMusic] = useState(false)
  if (wasMusic !== music) {
    setWasMusic(music)
    if (music) setTab('queue')
  }
  const [theaterRef, theaterOn, toggleTheater] = useTheater(phoneLandscape && hasVideo && !music)
  // Cinema mode is a quieter theater: full screen, only the film.
  const [cinemaWanted, setCinema] = useState(false)
  const cinema = cinemaWanted && theaterOn
  // Leaving full screen (Esc, the browser's own button) ends cinema mode too.
  if (cinemaWanted && !theaterOn) setCinema(false)
  const toggleCinema = useCallback(() => {
    if (cinema) {
      setCinema(false)
      toggleTheater()
      return
    }
    // Both updates land in the same render, so theater and cinema start together.
    setCinema(true)
    if (!theaterOn) toggleTheater()
  }, [cinema, theaterOn, toggleTheater])
  // On its side without a film full screen: the player and the panels share the width.
  const split = phoneLandscape && !theaterOn && !wide
  const people = useRoom((s) => s.participants.length)
  const stageShown = useCallStageShown()
  const keyboard = useSoftKeyboard()
  const visible = useVisibleHeight()
  const ctrl = useController()
  const [askLeave, setAskLeave] = useState(false)
  // Typing in one column: keep the video in sight, smaller, and drop the rest.
  const compact = keyboard != null && !wide && !split

  // The panel is taller than what the keyboard leaves in a jam session: keep the text box in sight.
  useEffect(() => {
    if (!music || !compact) return
    const show = () => document.activeElement?.scrollIntoView({ block: 'nearest' })
    show()
    const id = setTimeout(show, 300)
    return () => clearTimeout(id)
  }, [music, compact, keyboard])

  useEffect(() => {
    document.title = room ? `${room.name} · Partello` : 'Partello'
    return () => {
      document.title = translate('Partello — Watch together. Wherever.')
    }
  }, [room])

  // The player mounts once the room is known; its script need not wait for that.
  useEffect(() => void loadYouTubeApi().catch(() => undefined), [])

  const videoSize = cx(
    // Short phones (iPhone SE): a smaller picture keeps the chat in reach.
    !split && '[@media(max-height:600px)_and_(orientation:portrait)]:max-w-[calc(27dvh*16/9)]',
    stageShown ? 'lg:max-w-[calc((100dvh-17rem)*16/9)]' : 'lg:max-w-[calc((100dvh-10.5rem)*16/9)]',
  )

  const leave = () => {
    call.leave()
    onLeave()
  }

  return (
    <div
      className="room-scope flex h-dvh flex-col overflow-hidden bg-room text-room-ink"
      style={(keyboard ?? visible) != null ? { height: keyboard ?? visible ?? undefined } : undefined}
    >
      <RoomHeader name={room?.name} onLeave={() => (ctrl.stopUpload ? setAskLeave(true) : leave())} side={wide ? { open: sideOpen, unread, toggle: () => setSideOpen((o) => !o) } : undefined} />
      <div
        className={cx(
          'min-h-0 flex-1 gap-2 px-2 pb-2 sm:gap-3 sm:px-3 sm:pb-3 lg:grid lg:overflow-hidden',
          split ? 'grid grid-cols-2 overflow-hidden' : 'flex flex-col overflow-y-auto',
          // The player's column grows and shrinks along with the panel's; leaving is quicker than coming.
          'lg:transition-[grid-template-columns,column-gap] lg:ease-out-soft',
          sideShown
            ? 'lg:grid-cols-[minmax(0,1fr)_370px] lg:duration-300 xl:grid-cols-[minmax(0,1fr)_400px]'
            : 'lg:grid-cols-[minmax(0,1fr)_0px] lg:gap-0 lg:duration-200',
        )}
      >
        <main className={cx('flex shrink-0 flex-col gap-2 sm:gap-3', split && 'min-h-0 overflow-y-auto', 'lg:min-h-0 lg:shrink lg:overflow-y-auto lg:scrollbar-thin')}>
          <div
            ref={theaterRef}
            className={cx(
              theaterOn
                ? 'fixed inset-0 z-50 flex flex-col bg-black'
                : // Never squeezed: on a very short window the column scrolls instead.
                  cx('shrink-0 rounded-[1.25rem] border border-room-line bg-panel', music ? 'lg:flex-1' : 'overflow-hidden'),
            )}
            onKeyDown={(e) => e.key === 'Escape' && theaterOn && toggleTheater()}
          >
            {/* Two columns: the player, its controls and the call strip all fit one screen. */}
            {!synced ? (
              <StageLoading music={music} videoClassName={videoSize} />
            ) : music ? (
              <MusicStage roomy={wide} full={theaterOn} onToggleFull={toggleTheater} call={compact ? null : <CallControls compact joinable={false} />} />
            ) : (
            <SyncedPlayer
              fill={theaterOn}
              theater={theaterOn}
              onToggleTheater={toggleTheater}
              cinema={cinema}
              onToggleCinema={toggleCinema}
              overlay={cinema ? <CinemaOverlay onExit={toggleCinema} /> : theaterOn ? <TheaterOverlay /> : null}
              call={compact ? null : <CallControls compact />}
              videoClassName={videoSize}
              videoStyle={compact ? { maxWidth: Math.round(keyboard * 0.32 * (16 / 9)) } : undefined}
            />
            )}
          </div>
          <CallStage className={compact ? 'hidden' : undefined} />
        </main>

        <aside
          className={cx(
            'flex flex-1 flex-col overflow-hidden rounded-[1.25rem] border border-room-line bg-panel lg:min-h-0',
            // As wide as ever while it slides, so its text never re-wraps. Hidden, it takes no focus.
            'lg:w-[370px] lg:transition-[opacity,translate,visibility] lg:ease-out-soft xl:w-[400px]',
            split
              ? 'min-h-0'
              : music
                ? // Under the record and the lyrics little is left: the column scrolls to a panel of a useful size.
                  // The same while typing, or it would move away under the finger that leaves the text box.
                  tab === 'chat'
                  ? 'min-h-80'
                  : 'min-h-[75dvh]'
                : 'min-h-44 [@media(max-height:660px)]:min-h-36 [@media(max-height:600px)]:min-h-33 sm:min-h-48',
            sideShown ? 'lg:duration-300' : 'lg:invisible lg:translate-x-3 lg:opacity-0 lg:duration-200',
          )}
          aria-label={t('Room panels')}
        >
          <div role="tablist" aria-label={t('Room panels')} className="m-2 flex shrink-0 gap-1 rounded-full bg-raised p-1">
            <TabButton id="chat" current={tab} onSelect={setTab} icon={<MessageSquare className="size-4" />} badge={unread}>
              {t('Chat')}
            </TabButton>
            <TabButton id="queue" current={tab} onSelect={setTab} icon={<ListVideo className="size-4" />} count={queueLen}>
              {t('Queue')}
            </TabButton>
            <TabButton id="people" current={tab} onSelect={setTab} icon={<Users className="size-4" />} count={people}>
              {t('People')}
            </TabButton>
          </div>
          <TabPanel id="chat" current={tab}>
            <ChatPanel />
          </TabPanel>
          <TabPanel id="queue" current={tab}>
            <QueuePanel />
          </TabPanel>
          <TabPanel id="people" current={tab}>
            <PeoplePanel />
          </TabPanel>
        </aside>
      </div>
      {askLeave && <LeaveDialog onStay={() => setAskLeave(false)} onLeave={leave} />}
    </div>
  )
}

/**
 * Theater mode: the player area goes full screen with chat and reactions
 * over the video. Uses the Fullscreen API where it exists, and a fixed
 * full-window layout where it doesn't (iPhone). `auto` turns it on without a
 * tap (a phone held sideways), so that case uses the full-window layout only.
 */
function useTheater(auto: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [manual, setManual] = useState(false)
  // Leaving an automatic theater sticks until the phone turns upright again.
  const [dismissed, setDismissed] = useState(false)
  const [wasAuto, setWasAuto] = useState(auto)
  if (wasAuto !== auto) {
    setWasAuto(auto)
    if (!auto) setDismissed(false)
  }
  const on = manual || (auto && !dismissed)

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setManual(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const toggle = useCallback(() => {
    if (on) {
      setManual(false)
      if (auto) setDismissed(true)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
      return
    }
    setManual(true)
    const el = ref.current
    if (el?.requestFullscreen) void el.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined)
  }, [on, auto])

  return [ref, on, toggle] as const
}

/** Messages that arrived while the chat tab was hidden. */
function useUnread(chatVisible: boolean): number {
  const count = useRoom((s) => s.chat.reduce((n, e) => (e.kind === 'message' ? n + 1 : n), 0))
  const [seen, setSeen] = useState(count)
  if (chatVisible && seen !== count) setSeen(count)
  return chatVisible ? 0 : Math.max(0, count - seen)
}

function TabButton({
  id,
  current,
  onSelect,
  icon,
  badge,
  count,
  children,
}: {
  id: Tab
  current: Tab
  onSelect: (t: Tab) => void
  icon: ReactNode
  badge?: number
  count?: number
  children: ReactNode
}) {
  const t = useT()
  const selected = id === current
  return (
    <button
      role="tab"
      id={`tab-${id}`}
      aria-selected={selected}
      aria-controls={`panel-${id}`}
      tabIndex={selected ? 0 : -1}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        const order: Tab[] = ['chat', 'queue', 'people']
        const i = order.indexOf(id)
        const next = e.key === 'ArrowRight' ? order[(i + 1) % 3] : e.key === 'ArrowLeft' ? order[(i + 2) % 3] : null
        if (next) {
          onSelect(next)
          document.getElementById(`tab-${next}`)?.focus()
        }
      }}
      className={cx(
        'relative flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full text-[0.9375rem] font-semibold transition-[background-color,color,box-shadow]',
        selected ? 'bg-panel text-room-ink shadow-soft' : 'text-room-muted hover:text-room-ink',
      )}
    >
      {icon}
      {children}
      {!!count && <span className="tabular text-small text-room-muted">{count}</span>}
      {!!badge && (
        <span
          className="tabular min-w-5 rounded-full bg-brand px-1.5 text-xs leading-5 font-bold text-white"
          aria-label={t('{n} unread', { n: badge })}
        >
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </button>
  )
}

function TabPanel({ id, current, children }: { id: Tab; current: Tab; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} hidden={id !== current} className="min-h-0 flex-1">
      {children}
    </div>
  )
}

/**
 * Stands in for the player until the room's state arrives, in the same place
 * and size. It claims nothing about what is on or who controls it. A quick
 * connection never gets to see the words.
 */
function StageLoading({ music, videoClassName }: { music: boolean; videoClassName: string }) {
  const t = useT()
  const again = useRoom((s) => s.status === 'reconnecting')
  const Friends = music ? JamFriends : CouchFriends
  const words = (
    <div role="status" className="pop-in flex flex-col items-center gap-4 text-center [animation-delay:300ms]">
      <Friends className="w-[clamp(8rem,22vw,15rem)]" />
      <p className="inline-flex items-center gap-2.5 text-lead font-semibold text-room-muted">
        <Spinner className="size-4" />
        {again ? t('No connection yet. Trying again…') : t('Connecting to the room…')}
      </p>
    </div>
  )
  if (music) return <div className="grid min-h-[30rem] place-items-center p-6 lg:h-full lg:min-h-0">{words}</div>
  return (
    <div className="flex flex-col bg-brand-soft">
      <div className={cx('mx-auto grid aspect-video w-full place-items-center', videoClassName)}>{words}</div>
      <div aria-hidden="true" className="flex h-36 flex-col gap-2.5 bg-panel px-3 pt-4 sm:h-[82px]">
        <div className="h-1 shrink-0 rounded-full bg-raised" />
        <div className="flex gap-2">
          <div className="size-10 rounded-full bg-raised" />
          <div className="size-10 rounded-full bg-raised" />
          <div className="ml-auto h-10 w-28 rounded-full bg-raised" />
        </div>
      </div>
    </div>
  )
}

/** A window with a side panel; the arrow turns to where the panel goes next. */
function PanelIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-[18px]" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
      <path d="m7.5 9 3 3-3 3" className={cx('origin-[9px_12px] transition-transform ease-out-soft', open ? 'duration-300' : 'rotate-180 duration-200')} />
    </svg>
  )
}

interface SideToggle {
  open: boolean
  unread: number
  toggle: () => void
}

function RoomHeader({ name, onLeave, side }: { name?: string; onLeave: () => void; side?: SideToggle }) {
  const t = useT()
  const room = useRoom((s) => s.room)
  const self = useSelf()
  const [settingsOpen, setSettingsOpen] = useState(false)

  return (
    <header className="flex h-14 shrink-0 items-center gap-1 px-2 sm:h-16 sm:gap-2.5 sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 pr-1 sm:gap-2.5 sm:pr-0">
        <Link
          to="/"
          className="grid size-10 sm:-ml-1 shrink-0 place-items-center rounded-xl transition-colors hover:bg-raised"
          aria-label={t('Partello home')}
          title={t('Partello home')}
        >
          {/* The bubble's tail makes it look high; one pixel down centres it on the name. */}
          <LogoMark className="size-8 translate-y-px" />
        </Link>
        <h1 className="truncate text-base leading-8 font-bold tracking-[-0.01em] sm:text-lead">{name ?? t('Loading room…')}</h1>
        {room?.has_password && <Lock className="size-4 shrink-0 text-room-muted" aria-label={t('Protected with a PIN')} />}
        <Faces />
        <ConnectionNotice />
      </div>
      {self?.is_host && room && (room.settings.modes ?? 'both') === 'both' && <ModeSwitch mode={room.settings.mode ?? 'watch'} />}
      <LanguageSwitch className="max-sm:hidden" />
      <ThemeSwitch className="max-sm:hidden" />
      <InviteButton />
      <NotifyButton />
      {self?.is_host && (
        <IconButton label={t('Room settings')} onClick={() => setSettingsOpen(true)}>
          <Settings className="size-[18px]" />
        </IconButton>
      )}
      {side && (
        <IconButton
          label={side.open ? t('Hide side panel') : t('Show side panel')}
          onClick={side.toggle}
          aria-expanded={side.open}
          className="relative"
        >
          <PanelIcon open={side.open} />
          {!side.open && side.unread > 0 && (
            <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-brand" aria-label={t('{n} unread', { n: side.unread })} />
          )}
        </IconButton>
      )}
      <IconButton label={t('Leave room')} onClick={onLeave}>
        <LogOut className="size-[18px]" />
      </IconButton>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </header>
  )
}

/** The host turns the room into a jam session and back. What is on stays on. */
function ModeSwitch({ mode }: { mode: RoomMode }) {
  const t = useT()
  const ctrl = useController()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const change = async (next: RoomMode) => {
    if (next === mode || busy) return
    setBusy(true)
    try {
      await api.updateSettings(ctrl.slug, ctrl.token, { mode: next })
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('Could not save settings'), 'error')
    } finally {
      setBusy(false)
    }
  }
  const options = [
    ['watch', t('Watch'), MonitorPlay],
    ['music', t('Music'), Music],
  ] as const
  return (
    <div role="group" aria-label={t('What the room is for')} className="flex shrink-0 rounded-full bg-raised p-0.5 sm:p-1">
      {options.map(([v, label, Icon]) => (
        <button
          key={v}
          type="button"
          aria-pressed={mode === v}
          aria-label={label}
          title={label}
          aria-busy={busy || undefined}
          onClick={() => void change(v)}
          className={cx(
            'inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-small font-semibold transition-[background-color,color,box-shadow]',
            mode === v ? 'bg-panel text-room-ink shadow-soft' : 'text-room-muted hover:text-room-ink',
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
          <span className="hidden xl:inline">{label}</span>
        </button>
      ))}
    </div>
  )
}

/** Who is here, as faces. The number is on the People tab too, so phones skip it. */
function Faces() {
  const t = useT()
  const people = useRoom((s) => s.participants)
  if (people.length === 0) return null
  const shown = people.slice(0, people.length > 4 ? 3 : 4)
  const names = people.map((p) => p.display_name).join(', ')
  return (
    <span className="hidden shrink-0 -space-x-2 sm:flex" role="img" aria-label={t('In the room: {names}', { names })} title={names}>
      {shown.map((p) => (
        <Avatar key={p.id} id={p.id} name={p.display_name} size="sm" className="pop-in ring-2 ring-room" />
      ))}
      {people.length > shown.length && (
        <span className="tabular grid size-7 place-items-center rounded-full bg-raised text-xs font-bold text-room-muted ring-2 ring-room">
          +{people.length - shown.length}
        </span>
      )}
    </span>
  )
}

/** Says something only when the connection needs attention. */
function ConnectionNotice() {
  const t = useT()
  // Before the first sync the stage says it.
  const status = useRoom((s) => (s.synced || s.status === 'closed' ? s.status : 'open'))
  const label = t(status === 'closed' ? 'Offline' : status === 'connecting' ? 'Connecting' : 'Reconnecting')
  return (
    <span className="shrink-0" role="status">
      {status !== 'open' && (
        <span className={cx('inline-flex items-center gap-1.5 text-small font-semibold', status === 'closed' ? 'text-danger' : 'text-room-muted')}>
          {status === 'closed' ? <WifiOff className="size-4" aria-hidden="true" /> : <Spinner className="size-3.5" />}
          <span className="sr-only sm:not-sr-only">{label}</span>
        </span>
      )}
    </span>
  )
}

function InviteButton() {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ready = useRoom((s) => s.synced)
  return (
    <>
      <Button
        tone="dark"
        variant="primary"
        size="sm"
        disabled={!ready}
        onClick={() => setOpen(true)}
        icon={<Link2 className="size-4" />}
        aria-haspopup="dialog"
      >
        <span className="max-sm:sr-only">{t('Invite')}</span>
      </Button>
      {open && <InviteDialog onClose={() => setOpen(false)} />}
    </>
  )
}

/** Leaving ends an upload this tab is still sending: say so first. */
function LeaveDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    d?.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onClose={onStay}
      className="m-auto w-[min(92vw,24rem)] rounded-[1.5rem] bg-panel p-6 text-room-ink shadow-pop backdrop:bg-ink/40" /* taste-skill-ignore: a real modal dialog */
      aria-labelledby="leave-title"
    >
      <h2 id="leave-title" className="text-lead font-extrabold">
        {t('Your video is still uploading')}
      </h2>
      <p className="pt-2 text-room-muted">{t('If you leave now, the upload stops and the film ends for everyone.')}</p>
      <div className="flex flex-wrap justify-end gap-2 pt-5">
        <Button variant="secondary" onClick={onLeave}>
          {t('Leave anyway')}
        </Button>
        <Button autoFocus onClick={onStay}>
          {t('Stay')}
        </Button>
      </div>
    </dialog>
  )
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const t = useT()
  const ctrl = useController()
  const room = useRoom((s) => s.room)
  const toast = useToast()
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(room?.name ?? '')
  const [control, setControl] = useState<ControlMode>(room?.settings.control_mode ?? 'host_only')
  const [queue, setQueue] = useState<QueueMode>(room?.settings.queue_mode ?? 'everyone')
  const [order, setOrder] = useState<ControlMode>(room?.settings.order_mode ?? 'host_only')
  const [modes, setModes] = useState<RoomModes>(room?.settings.modes ?? 'both')
  const roomHours = useRoom((s) => s.limits?.room_hours)
  const [permanent, setPermanent] = useState(!!room?.settings.permanent)
  const [pin, setPin] = useState('')
  const [removePin, setRemovePin] = useState(false)
  const hasPin = !!room?.has_password
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const d = ref.current
    d?.showModal()
    return () => d?.close()
  }, [])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const pinPatch = removePin ? '' : pin || undefined
      if (pinPatch && !/^\d{4}$/.test(pinPatch)) {
        setError(t('PIN must be exactly 4 digits'))
        setBusy(false)
        return
      }
      await api.updateSettings(ctrl.slug, ctrl.token, {
        name: name.trim(),
        control_mode: control,
        queue_mode: queue,
        order_mode: order,
        modes,
        permanent,
        pin: pinPatch,
      })
      // Remember the PIN on this device so invitations can include it.
      if (pinPatch !== undefined) storage.setRoomPin(ctrl.slug, pinPatch || null)
      toast(t('Room settings saved'))
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save settings'))
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[min(92vw,30rem)] rounded-[1.5rem] bg-panel p-0 text-room-ink shadow-pop backdrop:bg-ink/40 backdrop:backdrop-blur-sm" /* taste-skill-ignore: a real modal dialog */
      aria-labelledby="settings-title"
    >
      <form onSubmit={save} className="flex flex-col gap-6 p-6">
        <h2 id="settings-title" className="text-heading font-extrabold tracking-[-0.02em]">
          {t('Room settings')}
        </h2>
        <label className="flex flex-col gap-2">
          <span className="font-semibold">{t('Room name')}</span>
          <input
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            className="h-11 rounded-xl border border-room-line px-3 focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none"
          />
        </label>
        <div>
          <Choice
            legend={t('This room is for')}
            value={modes}
            onChange={(v) => setModes(v as RoomModes)}
            options={[
              ['both', t('Both')],
              ['watch', t('Watch only')],
              ['music', t('Music only')],
            ]}
          />
          <p className="pt-2 text-small text-room-muted">
            {modes === 'both' ? t('You switch between watching and music at the top of the room.') : t('The room stays in this mode and nobody can switch.')}
          </p>
        </div>
        <Choice
          legend={t('Who can play, pause and skip')}
          value={control}
          onChange={(v) => setControl(v as ControlMode)}
          options={[
            ['host_only', t('Only the host')],
            ['everyone', t('Everyone')],
          ]}
        />
        <Choice
          legend={t('Who can add videos')}
          value={queue}
          onChange={(v) => setQueue(v as QueueMode)}
          options={[
            ['everyone', t('Everyone')],
            ['host_only', t('Only the host')],
          ]}
        />
        <Choice
          legend={t('Who can change the order of the queue')}
          value={order}
          onChange={(v) => setOrder(v as ControlMode)}
          options={[
            ['host_only', t('Only the host')],
            ['everyone', t('Everyone')],
          ]}
        />
        <div className="flex flex-col gap-1.5">
          <label className="flex items-center gap-2.5 font-medium">
            <input type="checkbox" checked={permanent} onChange={(e) => setPermanent(e.target.checked)} className="size-4 accent-brand" />
            {t('Keep this room forever')}
          </label>
          <p className="pl-6.5 text-small text-room-muted">
            {permanent
              ? t('The link keeps working, so your group can come back to the same room every time.')
              : roomHours
                ? t('Empty for {hours} h, the room is deleted with its chat, queue and films. Keep it to reuse the same link.', { hours: roomHours })
                : t('Rooms nobody visits for 30 days are deleted. Keep it to reuse the same link.')}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="room-pin-setting" className="font-medium">
            {hasPin ? t('Change the PIN') : t('Room PIN (optional)')}
          </label>
          <input
            id="room-pin-setting"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]{4}"
            maxLength={4}
            value={pin}
            disabled={removePin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="••••"
            aria-describedby="pin-setting-hint"
            className="tabular h-11 w-32 rounded-xl border border-room-line px-3 text-center text-lg tracking-[0.5em] placeholder:text-room-muted focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none disabled:opacity-50"
          />
          {hasPin && (
            <label className="flex items-center gap-2 text-small text-room-muted">
              <input type="checkbox" checked={removePin} onChange={(e) => setRemovePin(e.target.checked)} />
              {t('Remove the PIN')}
            </label>
          )}
          <p id="pin-setting-hint" className="text-small text-room-muted">
            {hasPin
              ? t('Leave empty to keep the current PIN. People already here stay; you never need it yourself.')
              : t('4 digits. Without a PIN, anyone with the link can join.')}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-small text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" tone="dark" variant="secondary" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" tone="dark" loading={busy}>
            {t('Save')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

function Choice({
  legend,
  value,
  onChange,
  options,
}: {
  legend: string
  value: string
  onChange: (v: string) => void
  options: [string, string][]
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-2 font-semibold">{legend}</legend>
      <div className="flex gap-1 rounded-full bg-raised p-1">
        {options.map(([v, label]) => (
          <label
            key={v}
            className={cx(
              'flex h-10 flex-1 cursor-pointer items-center justify-center rounded-full text-[0.9375rem] font-semibold transition-[background-color,color,box-shadow] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand',
              value === v ? 'bg-panel text-room-ink shadow-soft' : 'text-room-muted hover:text-room-ink',
            )}
          >
            <input type="radio" className="sr-only" name={legend} value={v} checked={value === v} onChange={() => onChange(v)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
