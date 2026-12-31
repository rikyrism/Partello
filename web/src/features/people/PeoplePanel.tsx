import { useState } from 'react'
import { Camera, CirclePlay, Crown, Mic, MicOff, UserX, Volume2, WifiOff } from 'lucide-react'
import { personStyle } from '../../lib/format'
import { Avatar } from '../../components/Avatar'
import { Button, IconButton } from '../../components/Button'
import { useController, useRoom, useSelf } from '../../room/context'
import type { Participant } from '../../realtime/protocol'
import { VolumeControl } from '../call/CallStage'
import { ThemePicker } from '../../components/ThemeSwitch'
import { useT } from '../../i18n'
import { LanguageSwitch } from '../../i18n/LanguageSwitch'

export function PeoplePanel() {
  const t = useT()
  const participants = useRoom((s) => s.participants)
  const max = useRoom((s) => s.room?.max_participants)
  const synced = useRoom((s) => s.synced)
  const self = useSelf()
  const sorted = [...participants].sort((a, b) => Number(b.is_host) - Number(a.is_host) || a.joined_at - b.joined_at)

  return (
    <div className="scrollbar-thin flex h-full flex-col overflow-y-auto px-3 py-3">
      <p className="pb-3 text-small text-room-muted">{t('{n} of {max} people here', { n: participants.length, max: max ?? '–' })}</p>
      {!synced ? (
        <div className="h-12 shrink-0 animate-pulse rounded-2xl bg-raised" aria-label={t('Loading people')} />
      ) : (
        <ul className="flex flex-col gap-1">
          {sorted.map((p) => (
            <PersonRow key={p.id} person={p} isSelf={p.id === self?.id} viewerIsHost={!!self?.is_host} />
          ))}
        </ul>
      )}
      {/* The header of a phone has no room for these. */}
      <section aria-label={t('On this device')} className="mt-auto flex shrink-0 flex-col gap-2 pt-4 sm:hidden">
        <div className="flex items-center justify-between border-t border-room-line pt-3">
          <h3 className="text-small font-semibold text-room-muted">{t('On this device')}</h3>
          <LanguageSwitch />
        </div>
        <ThemePicker />
      </section>
    </div>
  )
}

function PersonRow({ person, isSelf, viewerIsHost }: { person: Participant; isSelf: boolean; viewerIsHost: boolean }) {
  const t = useT()
  const ctrl = useController()
  const hostOnly = useRoom((s) => s.room?.settings.control_mode === 'host_only')
  const [confirmKick, setConfirmKick] = useState(false)
  const [confirmHost, setConfirmHost] = useState(false)
  const v = person.voice
  return (
    <li className="group flex min-h-14 items-center gap-3 rounded-2xl px-2 py-1.5 hover:bg-raised">
      <Avatar id={person.id} name={person.display_name} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate font-bold text-room-ink">
          <span className="person-ink truncate font-semibold" style={personStyle(person.id)}>
            {person.display_name}
          </span>
          {isSelf && <span className="text-room-muted">{t('(you)')}</span>}
        </p>
        <p className="flex flex-wrap items-center gap-x-2.5 text-small text-room-muted">
          {person.is_host && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sun-soft px-2 font-semibold text-sun-ink">
              <Crown className="size-3.5" aria-hidden="true" /> {t('Host')}
            </span>
          )}
          {hostOnly && !person.is_host && person.can_control && (
            <span className="inline-flex items-center gap-1">
              <CirclePlay className="size-3.5 shrink-0" aria-hidden="true" /> {t('Controls playback too')}
            </span>
          )}
          {!person.connected && (
            <span className="inline-flex items-center gap-1">
              <WifiOff className="size-3.5" aria-hidden="true" /> {t('Reconnecting')}
            </span>
          )}
          {v && (
            <span className="inline-flex items-center gap-1">
              {v.muted ? <MicOff className="size-3.5 text-danger" aria-hidden="true" /> : <Mic className="size-3.5" aria-hidden="true" />}
              {v.muted ? t('In call, muted') : t('In call')}
            </span>
          )}
          {v?.leaking && !v.muted && (
            <span className="inline-flex items-center gap-1">
              <Volume2 className="size-3.5 shrink-0" aria-hidden="true" /> {t('The film leaks into the microphone')}
            </span>
          )}
          {v?.camera && (
            <span className="inline-flex items-center gap-1">
              <Camera className="size-3.5" aria-hidden="true" /> {t('Camera on')}
            </span>
          )}
        </p>
      </div>
      {!isSelf && <VolumeControl peerId={person.id} name={person.display_name} />}
      {viewerIsHost && !isSelf && (
        <div className="flex items-center gap-1 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
          {hostOnly && !confirmKick && !confirmHost && (
            <IconButton
              size="sm"
              active={!!person.can_control}
              aria-pressed={!!person.can_control}
              label={
                person.can_control
                  ? t('Take the controls back from {name}', { name: person.display_name })
                  : t('Let {name} control playback', { name: person.display_name })
              }
              onClick={() => ctrl.grantControl(person.id, !person.can_control)}
            >
              <CirclePlay className="size-4" />
            </IconButton>
          )}
          {person.connected && !confirmKick && !confirmHost && (
            <IconButton size="sm" label={t('Make {name} the host', { name: person.display_name })} onClick={() => setConfirmHost(true)}>
              <Crown className="size-4" />
            </IconButton>
          )}
          {confirmHost && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  ctrl.hostTransfer(person.id)
                  setConfirmHost(false)
                }}
              >
                {t('Make host')}
              </Button>
              <Button tone="dark" variant="ghost" size="sm" onClick={() => setConfirmHost(false)}>
                {t('Cancel')}
              </Button>
            </>
          )}
          {confirmHost ? null : confirmKick ? (
            <>
              <Button tone="dark" variant="danger" size="sm" onClick={() => ctrl.kick(person.id)}>
                {t('Remove {name}', { name: person.display_name })}
              </Button>
              <Button tone="dark" variant="ghost" size="sm" onClick={() => setConfirmKick(false)}>
                {t('Cancel')}
              </Button>
            </>
          ) : (
            <IconButton
              size="sm"
              label={t('Remove {name} from the room', { name: person.display_name })}
              onClick={() => setConfirmKick(true)}
            >
              <UserX className="size-4" />
            </IconButton>
          )}
        </div>
      )}
    </li>
  )
}
