// People who cannot control playback ask the host instead: a small panel on
// their play button, and a popup with one button on the host's screen.

import { useEffect } from 'react'
import { Pause, Play } from 'lucide-react'
import { Button, IconButton } from '../../components/Button'
import { useToast } from '../../components/Toast'
import { usePopover } from '../../components/usePopover'
import { translate, useT } from '../../i18n'
import { useController, useRoom } from '../../room/context'
import type { AskAction } from '../../realtime/protocol'
import type { RoomController } from '../../room/controller'
import { expectedPosition } from './syncMath'


const hostName = (ctrl: RoomController) => ctrl.store.getState().participants.find((p) => p.is_host)?.display_name

export function askLabel(ctrl: RoomController, wish: 'play' | 'pause'): string {
  const name = hostName(ctrl) ?? translate('the host')
  return wish === 'pause' ? translate('Ask {name} to pause', { name }) : translate('Ask {name} to play', { name })
}

/** Sends the wish and says so. */
export function useAskHost() {
  const ctrl = useController()
  const toast = useToast()
  return (wish: AskAction) => {
    if (ctrl.askHost(wish)) toast(translate('Asked. {name} sees it right away.', { name: hostName(ctrl) ?? translate('The host') }))
  }
}

export function AskHostButton({ playing, disabled }: { playing: boolean; disabled: boolean }) {
  const t = useT()
  const ctrl = useController()
  const ask = useAskHost()
  const { open, setOpen, root, button, onKeyDown } = usePopover()
  const wish = playing ? 'pause' : 'play'
  const label = askLabel(ctrl, wish)
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <IconButton ref={button} size="sm" label={label} active={open} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
      </IconButton>
      {open && (
        <div
          role="group"
          aria-label={label}
          className="pop-in absolute bottom-full left-0 z-40 mb-2 w-64 rounded-2xl border border-room-line bg-panel p-4 text-room-ink shadow-pop"
        >
          <p className="mb-3 text-small text-room-muted">
            {playing ? t('Only the host can pause in this room.') : t('Only the host can press play in this room.')}
          </p>
          <div className="flex flex-col gap-2">
            {([wish, 'control'] as const).map((what) => (
              <Button
                key={what}
                size="sm"
                variant={what === 'control' ? 'secondary' : 'primary'}
                className="w-full"
                onClick={() => {
                  ask(what)
                  setOpen(false)
                }}
              >
                <span className="truncate">{what === 'control' ? t('Ask for the controls') : label}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** On the host's side: "Riky asks to pause", with the button to do it. */
export function useHostAsks() {
  const ctrl = useController()
  const toast = useToast()
  const isHost = useRoom((s) => s.participants.some((p) => p.id === s.selfId && p.is_host))
  useEffect(() => {
    if (!isHost) return
    return ctrl.onAsk((from, wish) => {
      const name = ctrl.store.getState().participants.find((p) => p.id === from)?.display_name
      if (!name) return
      if (wish === 'control') {
        toast(translate('{name} asks to control playback', { name }), 'info', {
          label: translate('Allow'),
          onClick: () => ctrl.grantControl(from, true),
        })
        return
      }
      toast(translate(wish === 'pause' ? '{name} asks to pause' : '{name} asks to play', { name }), 'info', {
        label: translate(wish === 'pause' ? 'Pause' : 'Play'),
        onClick: () => {
          const pb = ctrl.store.getState().playback
          if (pb?.status === (wish === 'pause' ? 'playing' : 'paused')) ctrl.control(wish, expectedPosition(pb, ctrl.clock.now()))
        },
      })
    })
  }, [ctrl, isHost, toast])
}
