// The host's volume for the film, on every device. Voices in the call are
// played separately, so they stay as loud as they were.

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { useRoomyPopover } from '../../components/useRoomyPopover'
import { useToast } from '../../components/Toast'
import { translate, useT } from '../../i18n'
import { api, ApiError } from '../../lib/api'
import { useController, useRoom } from '../../room/context'
import { useCall } from '../call/CallProvider'

/** A whole drag is sent as one change. */
const SEND_MS = 300
/** After the answer, the room's own message with the new volume is on its way. */
const SETTLE_MS = 600

export interface FilmVolumeState {
  /** 0 to 100. */
  volume: number
  setVolume: (volume: number) => void
}

/** The room's film volume. The host hears a change at once, the others when it is sent. */
export function useFilmVolume(): FilmVolumeState {
  const ctrl = useController()
  const toast = useToast()
  const room = useRoom((s) => s.room?.settings.film_volume) ?? 100
  const [draft, setDraft] = useState<number | null>(null)
  /** One at a time, so that the last choice is also the last to arrive. */
  const sending = useRef(Promise.resolve())

  useEffect(() => {
    if (draft == null) return
    let settle: ReturnType<typeof setTimeout> | undefined
    let over = false
    const send = setTimeout(() => {
      sending.current = sending.current.then(async () => {
        if (over) return
        try {
          await api.updateSettings(ctrl.slug, ctrl.token, { film_volume: draft })
          if (!over) settle = setTimeout(() => setDraft(null), SETTLE_MS)
        } catch (err) {
          if (over) return
          setDraft(null)
          toast(err instanceof ApiError ? err.message : translate('Could not save settings'), 'error')
        }
      })
    }, SEND_MS)
    return () => {
      over = true
      clearTimeout(send)
      clearTimeout(settle)
    }
  }, [draft, ctrl, toast])

  return { volume: draft ?? room, setVolume: setDraft }
}

const ICONS = [VolumeX, Volume, Volume1, Volume2]
const VolumeIcon = ({ volume }: { volume: number }) => {
  const Icon = ICONS[Math.ceil(volume / 34)]!
  return <Icon className="size-[18px] shrink-0" aria-hidden="true" />
}

export function FilmVolumeButton({ film }: { film: FilmVolumeState }) {
  const t = useT()
  const { open, toggle, style, root, button, onKeyDown } = useRoomyPopover('left', 288)
  const label = t('Film volume for everyone: {pct}%', { pct: film.volume })
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={toggle}
        className="tabular inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-raised px-3 text-small font-semibold text-room-ink transition-colors hover:bg-room-line"
      >
        <VolumeIcon volume={film.volume} />
        {film.volume}%
      </button>
      {open && (
        <div
          role="group"
          aria-label={t('Film volume')}
          style={style}
          className="pop-in z-40 rounded-2xl border border-room-line bg-panel p-4 text-room-ink shadow-pop"
        >
          <FilmVolumePanel film={film} />
        </div>
      )}
    </div>
  )
}

export function FilmVolumePanel({ film }: { film: FilmVolumeState }) {
  const t = useT()
  return (
    <>
      <div className="flex items-center justify-between font-semibold">
        <span>{t('Film volume')}</span>
        <span className="tabular">{film.volume}%</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={film.volume}
        aria-label={t('Film volume')}
        aria-valuetext={`${film.volume}%`}
        onChange={(e) => film.setVolume(Number(e.target.value))}
        className="seek my-2 w-full"
        style={{ '--at': `${film.volume}%`, '--here': `${film.volume}%` } as CSSProperties}
      />
      <p className="pb-3 text-small text-room-muted">{t('For everyone in the room. Voices in the call stay as loud as they are.')}</p>
      <TalkChoice />
    </>
  )
}

/** What the film does while friends talk: nothing, unless the host picks it. */
export function TalkChoice() {
  const t = useT()
  const { duckLevel, setDuckLevel } = useCall()
  const [wanted, setWanted] = useState<typeof duckLevel | null>(null)
  const pick = async (level: typeof duckLevel) => {
    if (wanted || level === duckLevel) return
    setWanted(level)
    await setDuckLevel(level)
    setWanted(null)
  }
  return (
    <fieldset aria-busy={!!wanted}>
      <legend className="pb-1 font-semibold">{t('While someone talks in the call')}</legend>
      {(['off', 'light', 'strong'] as const).map((level) => (
        <label key={level} className="flex min-h-10 cursor-pointer items-center gap-2.5">
          <input
            type="radio"
            name="film-talk"
            checked={(wanted ?? duckLevel) === level}
            onChange={() => void pick(level)}
            className="size-4 accent-brand"
          />
          {level === 'off' ? t('Volume stays the same') : level === 'light' ? t('A little quieter') : t('Much quieter')}
        </label>
      ))}
    </fieldset>
  )
}

/** Tells the others why their film is quiet. */
export function FilmVolumeNote({ volume }: { volume: number }) {
  const t = useT()
  if (volume >= 100) return null
  return (
    <span className="tabular inline-flex items-center gap-1.5 px-1 text-small text-room-muted" title={t('The host sets the film volume for everyone')}>
      <VolumeIcon volume={volume} /> {t('Film volume')} {volume}%
    </span>
  )
}
