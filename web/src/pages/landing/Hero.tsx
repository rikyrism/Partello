import { useState, type CSSProperties, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { ArrowRight, Check } from 'lucide-react'
import { Button } from '../../components/Button'
import { CouchFriends } from '../../components/Doodles'
import { storage } from '../../lib/storage'
import { ApiError } from '../../lib/api'
import { cx } from '../../lib/format'
import { RoomFragment } from './RoomFragment'
import { useT } from '../../i18n'
import { roomSlugFrom, useCreateRoom } from './useCreateRoom'

const delay = (i: number) => ({ '--i': i }) as CSSProperties

/** `flex-1` only in the row: in a column it would override the height. */
const FIELD =
  'h-13 min-w-0 rounded-full border border-line bg-paper px-5 text-body shadow-soft transition-[border-color,box-shadow] placeholder:text-muted focus:outline-none aria-invalid:border-danger max-sm:focus:border-brand max-sm:focus:shadow-[0_0_0_4px_var(--color-brand-soft)] sm:h-12 sm:flex-1 sm:border-0 sm:bg-transparent sm:px-4 sm:shadow-none'

export function Hero() {
  const t = useT()
  return (
    <section id="top" className="relative overflow-hidden bg-paper">
      <div className="mx-auto grid max-w-[1320px] items-center gap-12 px-5 pt-10 pb-20 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.18fr)] lg:gap-16 lg:pt-16 lg:pb-28">
        <div className="max-w-[34rem]">
          <h1 className="display text-head" data-reveal>
            {t('Watch together.')} <span className="text-brand">{t('Wherever.')}</span>
          </h1>
          <p className="mt-5 max-w-[44ch] text-lead text-muted" data-reveal style={delay(1)}>
            {t('Paste a YouTube link or upload your own video, send friends the link, and press play for everyone at once. Talk and chat while you watch.')}
          </p>
          <div data-reveal style={delay(2)}>
            <StartForm />
          </div>
          <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-small font-medium text-muted" data-reveal style={delay(3)}>
            {[t('Free, no sign-up'), t('Up to 16 people'), t('YouTube or your own videos')].map((s) => (
              <li key={s} className="inline-flex items-center gap-1.5">
                <Check className="size-4 text-mint" strokeWidth={3} aria-hidden="true" />
                {s}
              </li>
            ))}
          </ul>
        </div>

        <div className="hero-window relative mt-16 lg:mt-12" data-reveal style={delay(1)}>
          <div className="absolute -inset-x-4 -top-4 -bottom-8 rounded-[2rem] bg-brand-soft sm:-inset-x-6 lg:-right-10" aria-hidden="true" />
          <div className="relative h-[30rem] overflow-hidden rounded-[1.25rem] border border-line bg-panel shadow-pop sm:h-[34rem]">
            <RoomFragment />
          </div>
          <CouchFriends className="hero-friends pointer-events-none absolute -top-[4.6rem] right-6 w-32 sm:-top-[5.4rem] sm:w-36" />
        </div>
      </div>
    </section>
  )
}

/** Type a name, open a room. Or switch to pasting an invite link. */
function StartForm() {
  const t = useT()
  const [name, setName] = useState(() => storage.getName())
  const [mode, setMode] = useState<'create' | 'join'>('create')
  const [joinValue, setJoinValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const create = useCreateRoom()
  const navigate = useNavigate()
  const trimmed = name.trim()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (mode === 'join') {
      const slug = roomSlugFrom(joinValue)
      if (!slug) return setError(t('Paste the invite link your friend sent, or its 12-character code.'))
      navigate(`/r/${slug}`)
      return
    }
    if (!trimmed) return setError(t('Write your name first.'))
    create.mutate({ name: trimmed, roomName: t("{name}'s room", { name: trimmed }) })
  }

  const apiError = create.error instanceof ApiError ? create.error.message : create.error ? t('Something went wrong. Try again.') : null
  const shownError = error ?? apiError
  const inputId = mode === 'create' ? 'start-name' : 'start-join'

  return (
    <form onSubmit={submit} noValidate className="mt-8">
      <label htmlFor={inputId} className="mb-2 block text-small font-semibold">
        {mode === 'create' ? t('Your name') : t('Link or room code')}
      </label>
      <div
        className={cx(
          // Two full-size controls on a phone, one pill from `sm` up.
          'flex flex-col gap-3 transition-[border-color,box-shadow] sm:flex-row sm:gap-2 sm:rounded-full sm:border sm:bg-paper sm:p-2 sm:shadow-soft sm:focus-within:border-brand sm:focus-within:shadow-[0_0_0_4px_var(--color-brand-soft)]',
          shownError ? 'sm:border-danger' : 'sm:border-line',
        )}
      >
        {mode === 'create' ? (
          <input
            key="name"
            id="start-name"
            value={name}
            maxLength={32}
            autoComplete="nickname"
            onChange={(e) => {
              setName(e.target.value)
              setError(null)
            }}
            placeholder={t('Your name')}
            aria-invalid={!!shownError}
            aria-describedby={shownError ? 'start-error' : 'start-hint'}
            className={cx(FIELD, 'font-medium placeholder:font-normal')}
          />
        ) : (
          <input
            key="join"
            id="start-join"
            value={joinValue}
            autoFocus
            onChange={(e) => {
              setJoinValue(e.target.value)
              setError(null)
            }}
            placeholder={t('Link or room code')}
            aria-invalid={!!shownError}
            aria-describedby={shownError ? 'start-error' : undefined}
            className={FIELD}
          />
        )}
        <Button type="submit" size="lg" className="group sm:h-12" loading={create.isPending}>
          {mode === 'create' ? t('Create a room') : t('Join the room')}
          <ArrowRight className="size-5 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-small">
        {shownError ? (
          <p id="start-error" role="alert" className="font-medium text-danger">
            {shownError}
          </p>
        ) : (
          <p id="start-hint" className="text-muted" aria-live="polite">
            {mode === 'create' && trimmed ? t("{name}'s room", { name: trimmed }) : '\u00a0'}
          </p>
        )}
        <button
          type="button"
          className="-my-2 py-2 font-semibold text-brand underline-offset-4 hover:underline"
          onClick={() => {
            setMode((m) => (m === 'create' ? 'join' : 'create'))
            setError(null)
          }}
        >
          {mode === 'create' ? t('Join a room') : t('Create a room instead')}
        </button>
      </div>
    </form>
  )
}
