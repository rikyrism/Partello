import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ApiError, type RoomSummary } from '../lib/api'
import { storage } from '../lib/storage'
import { Button } from '../components/Button'
import { Wordmark } from '../components/Wordmark'
import { useT } from '../i18n'
import { ThemeSwitch } from '../components/ThemeSwitch'
import { LanguageSwitch } from '../i18n/LanguageSwitch'
import { Lock } from 'lucide-react'
import { CouchFriends, JamFriends, KeyFriend } from '../components/Doodles'

/** Shown to anyone opening an invite link without a session: pick a name, join. */
export function JoinGate({
  slug,
  summary,
  loading,
  onJoin,
}: {
  slug: string
  summary?: RoomSummary
  loading: boolean
  onJoin: (name: string, pin?: string) => Promise<void>
}) {
  const t = useT()
  const [name, setName] = useState(() => storage.getName())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pin, setPin] = useState('')
  const [askPin, setAskPin] = useState(false)
  const isHost = !!storage.getHostKey(slug)
  // The host key opens a PIN room without the PIN.
  const needsPin = askPin || (!isHost && !!summary?.room.has_password)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('Enter a name so people know who you are.'))
      return
    }
    if ([...trimmed].length > 32) {
      setError(t('Keep it to 32 characters or fewer.'))
      return
    }
    if (needsPin && !/^\d{4}$/.test(pin)) {
      setError(t('Enter the 4-digit room PIN.'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onJoin(trimmed, needsPin ? pin : undefined)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'pin_required') setAskPin(true)
      setError(err instanceof ApiError ? err.message : t('Something went wrong. Try again.'))
      setBusy(false)
    }
  }

  const music = summary?.room.settings.mode === 'music'
  const count = summary?.participant_count ?? 0
  return (
    <main className="flex min-h-dvh flex-col bg-surface px-5 py-5 text-ink sm:px-8">
      <div className="mx-auto flex w-full max-w-[1320px] items-center justify-between">
        <Link to="/" className="w-fit text-lead" aria-label={t('Partello home')}>
          <Wordmark />
        </Link>
        <div className="flex items-center gap-2">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
      </div>
      <div className="flex flex-1 items-center justify-center py-10">
        <form onSubmit={submit} className="w-full max-w-[30rem] rounded-[1.75rem] bg-paper p-6 shadow-lift sm:p-9" noValidate>
          {needsPin ? (
            <KeyFriend className="mx-auto -mt-2 w-28" />
          ) : music ? (
            <JamFriends className="mx-auto -mt-2 w-44" />
          ) : (
            <CouchFriends className="mx-auto -mt-2 w-44" />
          )}
          <div className="mt-4 text-center">
            <p className="text-base font-semibold text-brand">{isHost ? t('Welcome back to your room') : music ? t("You're invited to the jam session") : t("You're invited to")}</p>
            <h1 className="display pt-1 text-[clamp(1.75rem,5vw,2.5rem)] break-words">
              {loading ? <span className="inline-block h-[0.9em] w-2/3 animate-pulse rounded-lg bg-raised align-middle" /> : summary?.room.name ?? t('A Partello room')}
            </h1>
            <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1 text-small font-medium text-muted">
              <span className={count > 0 ? 'size-2 rounded-full bg-mint' : 'size-2 rounded-full bg-room-line'} aria-hidden="true" />
              {loading ? '\u00a0' : count === 0 ? t('Nobody is here yet. You are first.') : count === 1 ? t('1 person is here right now.') : t('{n} people are here right now.', { n: count })}
            </p>
            {music && <p className="pt-3 text-small text-muted">{t('Add songs from here and follow the lyrics.')}</p>}
          </div>
          <div className="mt-7 flex flex-col gap-2">
            <label htmlFor="display-name" className="text-small font-semibold">
              {t('Your name')}
            </label>
            <input
              id="display-name"
              autoFocus
              autoComplete="nickname"
              maxLength={32}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
              placeholder={t('How friends will see you')}
              aria-invalid={!!error}
              aria-describedby={error ? 'join-error' : undefined}
              className="h-13 rounded-xl border border-line bg-paper px-4 text-lead font-medium placeholder:font-normal placeholder:text-muted focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none aria-invalid:border-danger"
            />
            {needsPin && (
              <>
                <label htmlFor="room-pin" className="mt-3 flex items-center gap-2 text-small font-semibold">
                  <Lock className="size-4" aria-hidden="true" /> {t('Room PIN')}
                </label>
                <input
                  id="room-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  pattern="[0-9]{4}"
                  maxLength={4}
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                    setError(null)
                  }}
                  placeholder="••••"
                  aria-describedby="pin-hint"
                  aria-invalid={!!error}
                  className="tabular h-13 w-40 rounded-xl border border-line px-4 text-center text-2xl tracking-[0.5em] placeholder:text-muted focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none"
                />
                <p id="pin-hint" className="text-small text-muted">
                  {t('Ask the host for the 4-digit PIN.')}
                </p>
              </>
            )}
            {error && (
              <p id="join-error" role="alert" className="text-small font-medium text-danger">
                {error}
              </p>
            )}
          </div>
          <Button type="submit" size="lg" className="mt-6 w-full" loading={busy} disabled={summary?.is_full}>
            {summary?.is_full ? t('Room is full') : t('Join the room')}
          </Button>
          <p className="mt-4 text-center text-small text-muted">{t('No account needed. Your camera and microphone stay off until you join a call.')}</p>
        </form>
      </div>
    </main>
  )
}
