// The jam session screen: a record player, the song's lyrics and a code to
// scan, for a TV or laptop next to the speaker. On phones the same screen is a
// silent remote (unless the room or its owner wants sound there).

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Maximize, Minimize, Minus, Pause, Play, Plus, SkipForward, Volume2, VolumeX } from 'lucide-react'
import { AddedBy } from '../../components/AddedBy'
import { Button, IconButton, Spinner } from '../../components/Button'
import { JamFriends } from '../../components/Doodles'
import { useToast } from '../../components/Toast'
import { usePopover } from '../../components/usePopover'
import { useCall } from '../call/CallProvider'
import { TalkChoice } from '../player/FilmVolume'
import { useT } from '../../i18n'
import { api, ApiError } from '../../lib/api'
import { cx, formatTime } from '../../lib/format'
import { qrPath } from '../../lib/qr'
import { storage } from '../../lib/storage'
import type { Playback, SoundMode } from '../../realtime/protocol'
import { useCanControl, useController, useRoom, useSelf } from '../../room/context'
import { AskHostButton, useHostAsks } from '../player/AskHost'
import { SkipVoteButton } from '../player/SkipVote'
import { SyncedPlayer } from '../player/SyncedPlayer'
import { expectedPosition } from '../player/syncMath'
import { ReactionOverlay, ReactionPicker } from '../reactions/Reactions'
import { Lyrics } from './Lyrics'
import { TranslationMenu } from './TranslationMenu'
import { useLyrics } from './useLyrics'
import { useTranslation } from './useTranslation'
import { songOf } from './song'
import { SongSwap } from './SongSwap'
import { Turntable } from './Turntable'

/** One step of "lyrics earlier / later" (seconds). */
const SHIFT = 0.25
/** Words are read a moment before they are sung (seconds). */
const EARLY = 0.2
/** A song nobody's player reports the end of still makes room for the next (seconds). */
const OVERDUE = 6
const QUIET_MS = 4000

/** Of several tabs with the same room, one sets the pace. */
function useOnlyTab(name: string, wanted: boolean): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!wanted || !navigator.locks) return
    const waiting = new AbortController()
    let release: (() => void) | undefined
    navigator.locks
      .request(name, { signal: waiting.signal }, () => {
        if (waiting.signal.aborted) return
        setHeld(true)
        return new Promise<void>((done) => (release = done))
      })
      .catch(() => {})
    return () => {
      waiting.abort()
      release?.()
      setHeld(false)
    }
  }, [name, wanted])
  // Without the API (plain http) every tab believes it is alone.
  return wanted && (held || !navigator.locks)
}

/** Seconds a song must run after an ad before the video hides again. */
const AD_OVER = 3

/** Whether this device makes the sound: its own choice, else what the room says. */
function useSpeaker(): [boolean, SoundMode, (on: boolean) => void] {
  const { slug } = useController()
  const sound = useRoom((s) => s.room?.settings.sound) ?? 'host'
  const [picked, setPicked] = useState<{ sound: SoundMode; on: boolean } | null>(null)
  // The device the room was made on is the host's; a phone that only stands in
  // for a host who lost the connection must not start to play.
  const byRoom = sound === 'everyone' || !!storage.getHostKey(slug)
  const own = picked?.sound === sound ? picked.on : storage.getSpeaker(slug, sound)
  const choose = (on: boolean) => {
    storage.setSpeaker(slug, sound, on)
    setPicked({ sound, on })
  }
  return [own ?? byRoom, sound, choose]
}

export function MusicStage({
  roomy,
  full,
  onToggleFull,
  call,
}: {
  roomy: boolean
  full: boolean
  onToggleFull: () => void
  call?: ReactNode
}) {
  const t = useT()
  const ctrl = useController()
  const playback = useRoom((s) => s.playback)
  const canControl = useCanControl()
  const [speaker, sound, setSpeaker] = useSpeaker()
  // Only heard: the record is the picture. An ad may need a click, though.
  const [seen, setSeen] = useState(false)
  /** The video was opened for an ad: since when the song runs again. */
  const forAd = useRef<{ from: number | null } | null>(null)
  const canSearch = useRoom((s) => s.limits?.search_enabled)
  const isHost = !!useSelf()?.is_host
  // One player only: the server knows exactly one host. Other speakers follow.
  const lead = useOnlyTab(`partello:lead:${ctrl.slug}`, speaker && isHost && sound === 'host')
  const idle = !playback?.item || playback.status === 'idle'
  const item = idle ? null : playback!.item
  const playing = playback?.status === 'playing'
  const duration = playback?.duration ?? null
  const song = useMemo(() => (item ? songOf(item) : null), [item])
  const lyrics = useLyrics(item, duration)
  const translation = useTranslation(lyrics.status === 'found' ? lyrics.id : null)

  const [shift, setShift] = useState<{ id: string; by: number } | null>(null)
  const shiftBy = !item ? 0 : shift?.id === item.video_id ? shift.by : storage.getLyricShift(item.video_id)
  const nudge = (by: number) => {
    if (!item) return
    const next = Math.round((shiftBy + by) * 100) / 100
    storage.setLyricShift(item.video_id, next)
    setShift({ id: item.video_id, by: next })
  }
  // Next to the speaker the lyrics follow the sound itself; the room's clock
  // may be a few tenths of a second away from it.
  const heard = useRef<{ playback: Playback; start: number; stopped: number | null } | null>(null)
  const onHeard = useCallback((seconds: number, pb: Playback, running: boolean) => {
    if (forAd.current) {
      forAd.current.from = running ? (forAd.current.from ?? seconds) : null
      // The ad is over: back to the record.
      if (running && seconds - forAd.current.from! > AD_OVER) {
        forAd.current = null
        setSeen(false)
      }
    }
    if (!running && !lead) {
      // Only the leading player makes the room wait; for others it goes on.
      heard.current = null
      return
    }
    const start = seconds - performance.now() / 1000
    const last = heard.current
    // The player's time is a little uneven: small differences are smoothed.
    const same = running && last?.stopped === null && last.playback.item?.id === pb.item?.id && Math.abs(last.start - start) < 0.25
    heard.current = { playback: pb, stopped: running ? null : seconds, start: same ? last.start + (start - last.start) * 0.3 : start }
  }, [lead])
  const time = useCallback(() => {
    const pb = ctrl.store.getState().playback
    if (!pb) return 0
    const own = speaker && pb.status === 'playing' && heard.current?.playback === pb ? heard.current : null
    const here = own && (own.stopped ?? own.start + performance.now() / 1000)
    return (here ?? expectedPosition(pb, ctrl.clock.now())) + EARLY + shiftBy
  }, [ctrl, shiftBy, speaker])

  const position = usePosition(playback)
  const stage = useRef<HTMLElement>(null)

  // The speaker reports the end. If it is gone, someone in charge moves on.
  // Its length comes from a player, or else from the lyrics.
  const length = duration ?? (lyrics.status === 'found' ? lyrics.length : null)
  const itemId = item?.id
  const over = playing && !!length && position >= length - 0.5
  useEffect(() => {
    if (!itemId || !over || speaker || !canControl) return
    const id = setTimeout(() => ctrl.reportEnded(itemId), OVERDUE * 1000)
    return () => clearTimeout(id)
  }, [itemId, over, speaker, canControl, ctrl])

  // On a TV the buttons step back until someone moves the mouse.
  const [quiet, setQuiet] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const wake = useCallback(() => {
    setQuiet(false)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setQuiet(true), QUIET_MS)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <section
      ref={stage}
      aria-label={t('Music')}
      onPointerMove={wake}
      onPointerDown={wake}
      onFocus={wake}
      className={cx(
        'jam bg-panel text-room-ink',
        roomy ? 'jam-roomy' : 'jam-stacked',
        full && 'jam-full min-h-0 flex-1 rounded-none!',
        full && quiet && 'jam-quiet',
      )}
    >
      <SongSwap id={item?.id ?? null} stage={stage} />
      {!speaker && <Asks />}
      <p className="sr-only" role="status">
        {song ? t('Now playing: {title}', { title: song.artist ? `${song.title}, ${song.artist}` : song.title }) : ''}
      </p>
      <div className="jam-deck">
        <Turntable
          videoId={item && !item.media_url ? item.video_id : null}
          thumbnail={item?.thumbnail_url ?? ''}
          playing={playing}
          loaded={!!item && playback?.status !== 'ended'}
          progress={duration ? position / duration : 0}
        />
        <ReactionOverlay />
      </div>
      <div className="jam-song min-w-0">
        {song && item ? (
          <div key={item.id} className="pop-in">
            <h2 className="jam-title display line-clamp-2">{song.title}</h2>
            <p className="jam-artist truncate text-room-muted">{song.artist}</p>
            <AddedBy item={item} sentence className="jam-picker pt-2" />
          </div>
        ) : (
          <h2 className="jam-title display">{t('Nothing playing yet')}</h2>
        )}
      </div>
      {speaker && (
        <div className={seen ? 'jam-video' : 'jam-unseen'}>
          <SyncedPlayer
            music
            unseen={!seen}
            lead={lead}
            skipBroken={sound === 'host' || isHost}
            videoClassName="aspect-square!"
            onHeard={onHeard}
            onLook={() => {
              forAd.current = { from: null }
              setSeen(true)
            }}
          />
        </div>
      )}
      <div className="jam-words">
        {idle || playback?.status === 'ended' ? (
          <div className="flex flex-col items-start gap-4">
            <JamFriends className="w-52" />
            <p className="max-w-md text-lead text-room-muted">
              {canSearch
                ? t('Search for a song or paste a YouTube Music link in the queue. It starts right away.')
                : t('Paste a YouTube Music link in the queue. It starts right away.')}
            </p>
          </div>
        ) : lyrics.status === 'found' ? (
          <Lyrics key={item!.id} lines={lyrics.lines} time={time} playing={playing} gloss={translation.gloss} />
        ) : lyrics.status === 'loading' ? (
          <p className="flex items-center gap-2 text-room-muted">
            <Spinner /> {t('Looking for the lyrics')}
          </p>
        ) : (
          <div className="flex flex-col items-start gap-4">
            <JamFriends className="w-52" still={!playing} />
            <p className="text-lead text-room-muted">{t('No timed lyrics for this song.')}</p>
          </div>
        )}
      </div>
      {roomy && <AddCode />}
      <div className="jam-bar">
        <Progress playback={playback} position={position} duration={duration} />
        <div className="jam-buttons relative flex flex-wrap items-center gap-1.5 max-sm:[&_button.h-9]:h-11 max-sm:[&_button.size-9]:size-11">
          {canControl ? (
            <>
              <IconButton
                size="sm"
                label={playing ? t('Pause for everyone') : t('Play for everyone')}
                disabled={!item}
                onClick={() => playback && ctrl.control(playing ? 'pause' : 'play', expectedPosition(playback, ctrl.clock.now()))}
              >
                {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
              </IconButton>
              <IconButton size="sm" label={t('Skip to the next song')} disabled={!item} onClick={() => ctrl.queueSkip()}>
                <SkipForward className="size-[18px]" />
              </IconButton>
            </>
          ) : (
            <>
              <AskHostButton playing={playing} disabled={!item} />
              <SkipVoteButton />
            </>
          )}
          {lyrics.status === 'found' && (
            <div role="group" aria-label={t('Lyrics timing')} className="jam-timing flex items-center gap-1 rounded-full bg-raised">
              <IconButton size="sm" label={t('Lyrics later')} onClick={() => nudge(-SHIFT)}>
                <Minus className="size-4" />
              </IconButton>
              <span className="tabular text-small font-semibold">
                {t('Lyrics')} {shiftBy ? `${shiftBy > 0 ? '+' : '−'}${Math.abs(shiftBy)}` : ''}
              </span>
              <IconButton size="sm" label={t('Lyrics earlier')} onClick={() => nudge(SHIFT)}>
                <Plus className="size-4" />
              </IconButton>
            </div>
          )}
          {translation.offered && <TranslationMenu target={translation.target} onPick={translation.pick} />}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            {call && <div className="order-last flex basis-full justify-center empty:hidden sm:order-none sm:basis-auto">{call}</div>}
            <SpeakerMenu
              speaker={speaker}
              sound={sound}
              onPick={setSpeaker}
              seen={seen}
              onSeen={(on) => {
                forAd.current = null
                setSeen(on)
              }}
            />
            <ReactionPicker />
            <IconButton size="sm" label={full ? t('Leave full screen') : t('Full screen')} onClick={onToggleFull}>
              {full ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
            </IconButton>
          </div>
        </div>
      </div>
    </section>
  )
}

/** The player shows what others ask for; without one here, this does. */
function Asks() {
  useHostAsks()
  return null
}

/** The room's position, often enough for a clock and the arm. */
function usePosition(playback: Playback | null): number {
  const ctrl = useController()
  const [now, setNow] = useState(() => ctrl.clock.now())
  const playing = playback?.status === 'playing'
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => setNow(ctrl.clock.now()), 500)
    return () => clearInterval(id)
  }, [playing, ctrl])
  return playback ? expectedPosition(playback, playing ? Math.max(now, playback.updated_at) : playback.updated_at) : 0
}

function Progress({ playback, position, duration }: { playback: Playback | null; position: number; duration: number | null }) {
  const t = useT()
  const ctrl = useController()
  const canControl = useCanControl()
  const [scrub, setScrub] = useState<number | null>(null)
  const max = duration ?? Math.max(position, 1)
  const shown = Math.min(scrub ?? position, max)
  const at = `${(shown / max) * 100}%`
  const commit = () => {
    if (scrub != null) ctrl.control('seek', scrub)
    setScrub(null)
  }
  return (
    <div className="flex items-center gap-3">
      <span className="tabular shrink-0 text-small text-room-muted">{formatTime(shown)}</span>
      <input
        type="range"
        aria-label={t('Seek')}
        aria-valuetext={formatTime(shown)}
        min={0}
        max={max}
        step={0.5}
        value={shown}
        disabled={!canControl || !duration || !playback?.item}
        onChange={(e) => setScrub(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={() => setScrub(null)}
        className="seek min-w-0 flex-1"
        style={{ '--at': duration ? at : '0%', '--here': duration ? at : '0%' } as CSSProperties}
      />
      <span className="tabular shrink-0 text-small text-room-muted">{duration ? formatTime(duration) : '–:––'}</span>
    </div>
  )
}

/** Scan to add songs from a phone, and whose song is next. */
function AddCode() {
  const t = useT()
  const { slug } = useController()
  const next = useRoom((s) => s.queue[0])
  const open = useRoom((s) => s.room?.settings.queue_mode !== 'host_only')
  const code = useMemo(() => qrPath(`${window.location.origin}/r/${slug}`), [slug])
  if (!open && !next) return null
  return (
    <div className="jam-add">
      {open && code && (
        <svg
          viewBox={`-3 -3 ${code.size + 6} ${code.size + 6}`}
          role="img"
          aria-label={t('Code with the link to this room')}
          shapeRendering="crispEdges"
          className="jam-code shrink-0 rounded-lg bg-white"
        >
          <path d={code.d} fill="#14172b" />
        </svg>
      )}
      <div className="min-w-0">
        {open && <p className="jam-scan text-lead font-extrabold">{t('Scan to add a song')}</p>}
        <p className="jam-next line-clamp-2 text-room-muted">
          {next ? t('Next: {title}, from {name}', { title: songOf(next).title, name: next.added_by_name }) : t('The queue is empty')}
        </p>
      </div>
    </div>
  )
}

interface SpeakerMenuProps {
  speaker: boolean
  sound: SoundMode
  onPick: (on: boolean) => void
  seen: boolean
  onSeen: (seen: boolean) => void
}

function SpeakerMenu({ speaker, sound, onPick, seen, onSeen }: SpeakerMenuProps) {
  const t = useT()
  const ctrl = useController()
  const self = useSelf()
  const inCall = useCall().status === 'joined'
  const toast = useToast()
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  /** Chosen, but not answered by the server yet. */
  const [wanted, setWanted] = useState<SoundMode | null>(null)

  const change = async (next: SoundMode) => {
    if (next === sound || wanted) return
    setWanted(next)
    try {
      await api.updateSettings(ctrl.slug, ctrl.token, { sound: next })
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('Could not save settings'), 'error')
    } finally {
      setWanted(null)
    }
  }
  const pick = () => {
    onPick(!speaker)
    setOpen(false)
  }

  return (
    <div ref={root} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx(
          'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-small font-semibold transition-colors',
          speaker ? 'bg-brand-soft text-brand-ink' : 'bg-raised text-room-ink hover:bg-room-line',
        )}
      >
        {speaker ? <Volume2 className="size-[18px]" aria-hidden="true" /> : <VolumeX className="size-[18px]" aria-hidden="true" />}
        <span className="max-[22rem]:sr-only">{speaker ? t('Plays here') : t('Silent here')}</span>
      </button>
      {open && (
        <div
          role="group"
          aria-label={t('Sound')}
          className="jam-menu pop-in absolute right-0 z-40 w-[min(18rem,calc(100vw-2rem))] rounded-2xl border border-room-line bg-panel p-4 text-room-ink shadow-pop"
        >
          {self?.is_host && (
            <fieldset aria-busy={!!wanted} className="pb-4">
              <legend className="pb-2 font-semibold">{t('Where the music plays')}</legend>
              {(['host', 'everyone'] as const).map((v) => (
                <label key={v} className="flex min-h-11 cursor-pointer items-center gap-2.5">
                  <input
                    type="radio"
                    name="jam-sound"
                    checked={(wanted ?? sound) === v}
                    onChange={() => void change(v)}
                    className="size-4 accent-brand"
                  />
                  {v === 'host' ? t("Only on the host's speaker") : t("On everyone's own device")}
                </label>
              ))}
            </fieldset>
          )}
          {self?.is_host && inCall && (
            <div className="pb-4">
              <TalkChoice />
            </div>
          )}
          <p className="pb-3 text-small text-room-muted">
            {speaker
              ? t('This device plays the music. Turning it off changes nothing for the others.')
              : sound === 'host'
                ? t("The music plays on the host's speaker. Want to listen with your own headphones? Turn it on here, just for you.")
                : t('You turned the music off on this device.')}
          </p>
          <Button size="sm" variant="secondary" className="w-full" onClick={pick}>
            {speaker ? t('Turn off on this device') : t('Play on this device')}
          </Button>
          {speaker && (
            <>
              <Button
                size="sm"
                variant="secondary"
                className="mt-2 w-full"
                onClick={() => {
                  onSeen(!seen)
                  setOpen(false)
                }}
              >
                {seen ? t('Hide the video') : t('Show the video')}
              </Button>
              {!seen && <p className="pt-2 text-small text-room-muted">{t('For example to skip an ad.')}</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
