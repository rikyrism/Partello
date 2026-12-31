// Call state for the room page: device tracks, the transport (peer-to-peer
// mesh, or a LiveKit SFU when the server has one), remote streams.
// Microphone permission is requested only when the user chooses to join.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useController, useRoom } from '../../room/context'
import { useToast } from '../../components/Toast'
import { translate } from '../../i18n'
import { api as http, ApiError } from '../../lib/api'
import type { DuckLevel } from '../../realtime/protocol'
import { DeviceError, getCamera, getMicrophone } from './media'
import { MeshCall, type CallTransport, type MeshEvents } from './mesh'
import type { SfuCall } from './sfu'
import { audioContext, useAnySpeaking } from './speaking'

type Status = 'idle' | 'joining' | 'joined'

export interface CallApi {
  status: Status
  muted: boolean
  camera: boolean
  cameraBusy: boolean
  localStream: MediaStream | null
  remoteStreams: Record<string, MediaStream>
  peerStates: Record<string, RTCPeerConnectionState>
  volumes: Record<string, number>
  join(withCamera: boolean): Promise<void>
  leave(): void
  toggleMute(): void
  toggleCamera(): Promise<void>
  setVolume(peerId: string, volume: number): void
  /** Only send audio while the talk key/button is held. */
  pushToTalk: boolean
  setPushToTalk(on: boolean): void
  talkHeld: boolean
  setTalkHeld(held: boolean): void
  /** How much the video gives way to voices: off, a little, or a lot. The host sets it for the room. */
  duckLevel: DuckLevel
  setDuckLevel(level: DuckLevel): Promise<void>
  /** Whether our microphone picks up the film from the speakers. */
  reportLeak(leaking: boolean): Promise<void>
  /** True unless ducking is off. */
  autoDuck: boolean
  /** A friend is talking right now and ducking is on. */
  ducking: boolean
}

const CallContext = createContext<CallApi | null>(null)

export function useCall(): CallApi {
  const call = useContext(CallContext)
  if (!call) throw new Error('useCall outside CallProvider')
  return call
}

/** The headphones tip is shown once per visit. */
let headphonesTold = false

export function CallProvider({ children }: { children: ReactNode }) {
  const ctrl = useController()
  const toast = useToast()
  const selfId = useRoom((s) => s.selfId)
  const participants = useRoom((s) => s.participants)
  const iceServers = useRoom((s) => s.iceServers)
  const callMode = useRoom((s) => s.limits?.call_mode ?? 'mesh')
  const synced = useRoom((s) => s.synced)
  const connection = useRoom((s) => s.status)

  const [status, setStatus] = useState<Status>('idle')
  const [muted, setMuted] = useState(false)
  const [camera, setCamera] = useState(false)
  const [cameraBusy, setCameraBusy] = useState(false)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({})
  const [peerStates, setPeerStates] = useState<Record<string, RTCPeerConnectionState>>({})
  const [volumes, setVolumes] = useState<Record<string, number>>({})
  const [pushToTalk, setPushToTalk] = useState(false)
  const [talkHeld, setTalkHeld] = useState(false)
  const duckLevel = useRoom((s) => s.room?.settings.duck) ?? 'light'
  const setDuckLevel = useCallback(
    async (duck: DuckLevel) => {
      try {
        await http.updateSettings(ctrl.slug, ctrl.token, { duck })
      } catch (err) {
        toast(err instanceof ApiError ? err.message : translate('Could not save settings'), 'error')
      }
    },
    [ctrl, toast],
  )
  const autoDuck = duckLevel !== 'off'

  const meshRef = useRef<CallTransport | null>(null)
  const sfuRef = useRef<SfuCall | null>(null)
  const micRef = useRef<MediaStreamTrack | null>(null)
  const camRef = useRef<MediaStreamTrack | null>(null)
  const leakingRef = useRef(false)
  const stateRef = useRef({ muted, camera })
  useEffect(() => {
    stateRef.current = { muted, camera }
  }, [muted, camera])

  const rebuildLocalStream = useCallback(() => {
    const tracks = [micRef.current, camRef.current].filter((t): t is MediaStreamTrack => !!t)
    setLocalStream(tracks.length ? new MediaStream(tracks) : null)
  }, [])

  const voiceIds = useMemo(
    () =>
      participants
        .filter((p) => p.voice && p.id !== selfId)
        .map((p) => p.id)
        .sort()
        .join(','),
    [participants, selfId],
  )
  const selfVoice = participants.find((p) => p.id === selfId)?.voice ?? null

  // Bumped by every teardown so an in-flight join can tell it was cancelled
  // (user left, page unmounted) while it awaited the microphone.
  const joinGen = useRef(0)
  // True between sending voice_join and seeing ourselves in the call.
  const awaitingServer = useRef(false)

  const teardown = useCallback(() => {
    joinGen.current += 1
    awaitingServer.current = false
    leakingRef.current = false
    meshRef.current?.close()
    meshRef.current = null
    sfuRef.current = null
    micRef.current?.stop()
    camRef.current?.stop()
    micRef.current = null
    camRef.current = null
    setLocalStream(null)
    setRemoteStreams({})
    setPeerStates({})
    setCamera(false)
    setMuted(false)
    setTalkHeld(false)
    setStatus('idle')
  }, [])
  // For callbacks created before teardown was (transport events).
  const teardownRef = useRef(teardown)
  useEffect(() => {
    teardownRef.current = teardown
  }, [teardown])

  const stopCamera = useCallback(async () => {
    camRef.current?.stop()
    camRef.current = null
    await meshRef.current?.setCamera(null)
    setCamera(false)
    rebuildLocalStream()
    ctrl.voiceUpdate(stateRef.current.muted, false, leakingRef.current)
  }, [ctrl, rebuildLocalStream])

  const startCamera = useCallback(async (): Promise<boolean> => {
    const gen = joinGen.current
    try {
      const track = await getCamera()
      if (gen !== joinGen.current) {
        // Left the call while the camera was starting: never leave it on.
        track.stop()
        return false
      }
      track.onended = () => {
        toast(translate('Your camera was disconnected'))
        void stopCamera()
      }
      camRef.current = track
      await meshRef.current?.setCamera(track)
      setCamera(true)
      rebuildLocalStream()
      return true
    } catch (err) {
      if (gen === joinGen.current) {
        toast(err instanceof DeviceError ? err.message : translate("Couldn't start your camera."), 'error')
      }
      return false
    }
  }, [toast, rebuildLocalStream, stopCamera])

  const attachMicRef = useRef<(mic: MediaStreamTrack, basic?: boolean) => void>(() => undefined)
  const attachMic = useCallback(
    (mic: MediaStreamTrack, basic = false) => {
      mic.onended = async () => {
        const gen = joinGen.current
        // Once more with plain settings, unnoticed when it works.
        const next = basic ? null : await getMicrophone({ basic: true, steady: leakingRef.current }).catch(() => null)
        if (gen !== joinGen.current || micRef.current !== mic) {
          next?.stop()
          return
        }
        if (next) {
          next.enabled = mic.enabled
          attachMicRef.current(next, true)
          await meshRef.current?.setMicrophone(next)
          rebuildLocalStream()
          return
        }
        toast(translate('Your microphone was disconnected'), 'error')
        setMuted(true)
        ctrl.voiceUpdate(true, stateRef.current.camera, leakingRef.current)
      }
      micRef.current = mic
    },
    [ctrl, toast, rebuildLocalStream],
  )
  useEffect(() => {
    attachMicRef.current = attachMic
  }, [attachMic])

  const join = useCallback(
    async (withCamera: boolean) => {
      if (status !== 'idle' || !selfId) return
      const gen = joinGen.current
      setStatus('joining')
      audioContext()
      let mic: MediaStreamTrack
      try {
        mic = await getMicrophone()
      } catch (err) {
        if (gen === joinGen.current) {
          toast(err instanceof DeviceError ? err.message : translate("Couldn't start your microphone."), 'error')
          setStatus('idle')
        }
        return
      }
      if (gen !== joinGen.current) {
        mic.stop() // cancelled while the permission prompt was open
        return
      }
      attachMic(mic)
      const events: MeshEvents = {
        sendSignal: (to, data) => ctrl.sendSignal(to, data),
        // A new object each time: the SFU reuses one MediaStream per person.
        onRemoteStream: (id, stream) => setRemoteStreams((s) => ({ ...s, [id]: stream })),
        onPeerState: (id, state) => setPeerStates((s) => ({ ...s, [id]: state })),
        onPeerClosed: (id) => {
          setRemoteStreams(({ [id]: _gone, ...rest }) => rest)
          setPeerStates(({ [id]: _gone, ...rest }) => rest)
        },
      }
      let transport: CallTransport
      if (callMode === 'sfu') {
        // Loaded only when needed; the token arrives after the server admits us.
        let mod: typeof import('./sfu')
        try {
          mod = await import('./sfu')
        } catch {
          if (gen === joinGen.current) {
            mic.stop()
            micRef.current = null
            toast(translate("Couldn't load the call. Check your connection and try again."), 'error')
            setStatus('idle')
          }
          return
        }
        if (gen !== joinGen.current) {
          mic.stop()
          return
        }
        const sfu = new mod.SfuCall({
          ...events,
          onDisconnected: () => {
            toast(translate('The call disconnected. Join again to keep talking.'), 'error')
            ctrl.voiceLeave()
            teardownRef.current()
          },
        })
        sfuRef.current = sfu
        transport = sfu
      } else {
        transport = new MeshCall(selfId, iceServers, events)
      }
      meshRef.current = transport
      await transport.setMicrophone(mic)
      let cameraOn = false
      if (withCamera) cameraOn = await startCamera()
      if (gen !== joinGen.current) {
        // Cancelled while the camera prompt was open: release it again.
        camRef.current?.stop()
        camRef.current = null
        setCamera(false)
        setLocalStream(null)
        return
      }
      rebuildLocalStream()
      setMuted(false)
      if (!ctrl.voiceJoin(false, cameraOn, false)) {
        toast(translate('Not connected. Try again in a moment.'), 'error')
        teardown()
        return
      }
      // Stay in "joining" until the server lists us in the call (see below);
      // a rejection (call full) tears everything down again.
      awaitingServer.current = true
    },
    [status, selfId, iceServers, callMode, ctrl, toast, attachMic, startCamera, rebuildLocalStream, teardown],
  )

  // SFU credentials arrive once the server accepted our voice_join.
  useEffect(
    () =>
      ctrl.onCallToken((url, token) => {
        const sfu = sfuRef.current
        if (!sfu) return
        sfu.connect(url, token).catch((err) => {
          console.warn('[call] could not connect to the call server', err)
          if (sfuRef.current !== sfu) return
          toast(translate("Couldn't connect to the call server. Try again in a moment."), 'error')
          ctrl.voiceLeave()
          teardownRef.current()
        })
      }),
    [ctrl, toast],
  )

  const reportLeak = useCallback(
    async (leaking: boolean) => {
      const mic = micRef.current
      if (!mic || leaking === leakingRef.current) return
      leakingRef.current = leaking
      ctrl.voiceUpdate(stateRef.current.muted, stateRef.current.camera, leaking)
      if (!leaking) return
      toast(translate('Your speakers play the film back into your microphone, so friends hear it twice. Use headphones, or hold a button to talk.'), 'info', {
        label: translate('Turn on push-to-talk'),
        onClick: () => setPushToTalk(true),
      })
      if (mic.getSettings().autoGainControl === false) return
      const gen = joinGen.current
      const next = await getMicrophone({ steady: true }).catch(() => null)
      if (!next) return
      if (gen !== joinGen.current || micRef.current !== mic) {
        next.stop()
        return
      }
      next.enabled = mic.enabled
      attachMic(next)
      await meshRef.current?.setMicrophone(next)
      mic.onended = null
      mic.stop()
      rebuildLocalStream()
    },
    [ctrl, toast, attachMic, rebuildLocalStream],
  )

  const leave = useCallback(() => {
    if (status === 'idle') return
    ctrl.voiceLeave()
    teardown()
  }, [status, ctrl, teardown])

  const toggleMute = useCallback(async () => {
    if (!micRef.current) return
    const next = !muted
    // The microphone was unplugged: find another one before claiming to talk.
    if (!next && micRef.current.readyState === 'ended') {
      const gen = joinGen.current
      let mic: MediaStreamTrack
      try {
        mic = await getMicrophone({ steady: leakingRef.current })
      } catch (err) {
        toast(err instanceof DeviceError ? err.message : translate("Couldn't start your microphone."), 'error')
        return
      }
      if (gen !== joinGen.current) {
        mic.stop()
        return
      }
      attachMic(mic)
      await meshRef.current?.setMicrophone(mic)
      rebuildLocalStream()
    }
    setMuted(next)
    ctrl.voiceUpdate(next, stateRef.current.camera, leakingRef.current)
  }, [muted, ctrl, toast, attachMic, rebuildLocalStream])

  // The microphone sends only when unmuted and, in push-to-talk, while held.
  useEffect(() => {
    if (micRef.current) micRef.current.enabled = !muted && (!pushToTalk || talkHeld)
  }, [muted, pushToTalk, talkHeld, localStream])

  // Hold Space to talk (unless typing). Releasing or leaving the window stops it.
  useEffect(() => {
    if (!pushToTalk || status !== 'joined') return
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !typing(e.target)) {
        e.preventDefault()
        setTalkHeld(true)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setTalkHeld(false)
    }
    const release = () => setTalkHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
    }
  }, [pushToTalk, status])

  const leakers = useMemo(() => participants.filter((p) => p.voice?.leaking).map((p) => p.id).join(','), [participants])
  const duckSources = useMemo(
    // Only friends' voices: your own talking does not make your film quieter
    // (echo cancellation keeps the film out of your microphone). Nor does a
    // friend whose microphone sends the film back: it would never be quiet.
    () => (status === 'joined' ? Object.entries(remoteStreams).flatMap(([id, s]) => (s && !leakers.split(',').includes(id) ? [s] : [])) : []),
    [status, remoteStreams, leakers],
  )
  const ducking = useAnySpeaking(duckSources, autoDuck && status === 'joined')

  const toggleCamera = useCallback(async () => {
    if (status !== 'joined' || cameraBusy) return
    setCameraBusy(true)
    try {
      if (camera) await stopCamera()
      else if (await startCamera()) ctrl.voiceUpdate(stateRef.current.muted, true, leakingRef.current)
    } finally {
      setCameraBusy(false)
    }
  }, [status, cameraBusy, camera, ctrl, startCamera, stopCamera])

  const setVolume = useCallback((peerId: string, volume: number) => {
    setVolumes((v) => ({ ...v, [peerId]: volume }))
  }, [])

  // Relay incoming signaling to the mesh.
  useEffect(() => ctrl.onSignal((from, data) => void meshRef.current?.handleSignal(from, data)), [ctrl])

  // Keep one peer connection per call member.
  useEffect(() => {
    if (status === 'joined') meshRef.current?.setPeers(voiceIds ? voiceIds.split(',') : [])
  }, [status, voiceIds])

  // The server confirmed the join: now we are in the call.
  useEffect(() => {
    if (status === 'joining' && awaitingServer.current && selfVoice) {
      awaitingServer.current = false
      setStatus('joined')
      if (!headphonesTold) {
        headphonesTold = true
        toast(translate("Use headphones so the video doesn't leak into your microphone."))
      }
    }
  }, [status, selfVoice, toast])

  // The server refused the join (e.g. the call filled up a moment earlier).
  useEffect(
    () =>
      ctrl.onServerError((code, message) => {
        // Only "the call is full" refuses a join; other conflicts are unrelated.
        if (awaitingServer.current && code === 'conflict' && message.startsWith('The call is full')) teardown()
      }),
    [ctrl, teardown],
  )

  // Never wait forever for a confirmation.
  useEffect(() => {
    if (status !== 'joining') return
    const id = setTimeout(() => {
      if (awaitingServer.current) {
        toast(translate('Not connected. Try again in a moment.'), 'error')
        ctrl.voiceLeave()
        teardown()
      }
    }, 10_000)
    return () => clearTimeout(id)
  }, [status, ctrl, toast, teardown])

  // The server drops a connection-less participant from the call; after we
  // reconnect, announce ourselves again so peers reconnect to us.
  const prevConnection = useRef(connection)
  useEffect(() => {
    const was = prevConnection.current
    prevConnection.current = connection
    if (!synced || connection !== 'open' || was === 'open') return
    if (status === 'joined' && !selfVoice) {
      // Peers dropped their connections to us when the server cleared our
      // seat; start fresh ones instead of reusing stale peer connections.
      queueMicrotask(() => {
        meshRef.current?.setPeers([])
        awaitingServer.current = true
        setStatus('joining')
        ctrl.voiceJoin(stateRef.current.muted, stateRef.current.camera, leakingRef.current)
      })
    }
  }, [synced, connection, status, selfVoice, ctrl])

  // Release devices when leaving the room page.
  useEffect(() => teardown, [teardown])

  const api = useMemo<CallApi>(
    () => ({
      status,
      muted,
      camera,
      cameraBusy,
      localStream,
      remoteStreams,
      peerStates,
      volumes,
      join,
      leave,
      toggleMute,
      toggleCamera,
      setVolume,
      pushToTalk,
      setPushToTalk,
      talkHeld,
      setTalkHeld,
      duckLevel,
      setDuckLevel,
      reportLeak,
      autoDuck,
      ducking,
    }),
    [
      status,
      muted,
      camera,
      cameraBusy,
      localStream,
      remoteStreams,
      peerStates,
      volumes,
      join,
      leave,
      toggleMute,
      toggleCamera,
      setVolume,
      pushToTalk,
      talkHeld,
      duckLevel,
      setDuckLevel,
      reportLeak,
      autoDuck,
      ducking,
    ],
  )

  return <CallContext.Provider value={api}>{children}</CallContext.Provider>
}
