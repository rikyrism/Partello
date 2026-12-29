import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { indexFirst } from '../lib/mp4'
import { attachSubtitles, canStartEarly, earlyStartShare, type EarlyProgress } from '../lib/upload'
import { storage } from '../lib/storage'
import { RoomController } from '../room/controller'
import { RoomContext } from '../room/context'
import { ReactionPicker } from '../features/reactions/Reactions'
import { E2EBadge } from '../components/E2EBadge'
import { reduce, initialRoomState } from '../room/store'
import { host, sync } from './fixtures'

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const box = (type: string, body: number[]) => [...u32(body.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...body]
const moov = (offsets: number[]) =>
  box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stco', [0, 0, 0, 0, ...u32(offsets.length), ...offsets.flatMap(u32)]))))))
const FTYP = box('ftyp', [1, 2, 3, 4])
const MDAT = box('mdat', [10, 11, 12, 13, 14, 15])
const file = (...parts: number[][]) => new Blob([new Uint8Array(parts.flat())])
const read = (b: Blob) =>
  new Promise<number[]>((ok) => {
    const r = new FileReader()
    r.onload = () => ok([...new Uint8Array(r.result as ArrayBuffer)])
    r.readAsArrayBuffer(b)
  })

describe('indexFirst', () => {
  it('moves the index in front of the media and keeps every offset right', async () => {
    const media = FTYP.length + 8
    const size = moov([0, 0]).length
    const out = await read(await indexFirst(file(FTYP, MDAT, moov([media, media + 3]))))
    expect(out).toEqual([...FTYP, ...moov([media + size, media + 3 + size]), ...MDAT])
    expect(out[media + size]).toBe(10)
  })

  it('leaves files alone that are fine, damaged or not MP4', async () => {
    const cases = [file(FTYP, moov([1]), MDAT), file(FTYP, MDAT), file([1, 2, 3]), file(), file(FTYP, MDAT, moov([30]).slice(0, 20))]
    for (const f of cases) expect(await indexFirst(f)).toBe(f)
  })
})

describe('starting before the upload is complete', () => {
  const film = (e: Partial<EarlyProgress>): EarlyProgress => ({ id: 'x', playable: 600, duration: 7200, secondsLeft: 600, ...e })

  it('starts at a quarter when the rest arrives in time', () => {
    expect(canStartEarly(film({}), 0.24)).toBe(false)
    expect(canStartEarly(film({}), 0.25)).toBe(true)
    expect(canStartEarly(film({ playable: 20 }), 0.3)).toBe(false)
  })

  it('waits longer on a slow connection, and says until when', () => {
    // Four hours in all for a two-hour film.
    const at = (share: number) => film({ secondsLeft: 14_400 * (1 - share) })
    const start = earlyStartShare(at(0.1), 0.1)
    expect(canStartEarly(at(start - 0.02), start - 0.02)).toBe(false)
    expect(canStartEarly(at(start + 0.02), start + 0.02)).toBe(true)
  })
})

describe('subtitles on a film that is still uploading', () => {
  it('are sent for that film, and a refusal is reported', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('{"id":"film"}', { status: 202 })).mockResolvedValueOnce(new Response('{}', { status: 422 }))
    vi.stubGlobal('fetch', fetch)
    const parts = { video: 'film', subtitles: ['a', 'b'], subtitle_offset: 2 }
    await attachSubtitles('room', 'secret', parts)
    expect(fetch.mock.calls[0]![0]).toBe('/api/rooms/room/uploads/merge')
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual(parts)
    await expect(attachSubtitles('room', 'secret', parts)).rejects.toThrow()
    vi.unstubAllGlobals()
  })
})

describe('host keys from links', () => {
  it('never replace the key kept on this device', () => {
    storage.setHostKey('room', 'real')
    storage.offerHostKey('room', 'fake')
    expect(storage.getHostKey('room')).toBe('real')
    storage.clearHostKey('room')
    storage.offerHostKey('room', 'link')
    expect(storage.getHostKey('room')).toBe('link')
    expect(localStorage.getItem('partello:host:room')).toBeNull()
  })
})

describe('chat', () => {
  it('drops a failed message when it is sent again', () => {
    const message = { id: 'm1', participant_id: host.id, display_name: 'N', body: 'hi', created_at: 1, nonce: 'n' }
    let s = reduce(initialRoomState, { type: 'chat_pending', message })
    expect(reduce(s, { type: 'chat_discard', id: 'm1' }).chat).toHaveLength(1)
    s = reduce(s, { type: 'chat_failed', nonce: 'n' })
    expect(reduce(s, { type: 'chat_discard', id: 'm1' }).chat).toHaveLength(0)
  })
})

describe('popovers in the player bar', () => {
  it('reactions open from one button, stay open while tapping and close on Escape', async () => {
    const ctrl = new RoomController('abcdefghijkm', 'pts_test')
    const send = vi.spyOn(ctrl.socket, 'send').mockReturnValue(true)
    ctrl.store.dispatch({ type: 'server', event: sync(host.id) })
    ctrl.store.dispatch({ type: 'status', status: 'open' })
    render(
      <RoomContext.Provider value={ctrl}>
        <ReactionPicker />
        <button>elsewhere</button>
      </RoomContext.Provider>,
    )
    const user = userEvent.setup()
    expect(screen.queryByRole('group')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'React' }))
    const heart = screen.getAllByRole('button', { name: /React with/ })[0]!
    await user.click(heart)
    await user.click(heart)
    expect(send.mock.calls.filter(([e]) => e.type === 'react')).toHaveLength(2)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'React' }))
    await user.click(screen.getByText('elsewhere'))
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('shows the encryption note only when asked', async () => {
    render(<E2EBadge />)
    expect(screen.queryByRole('status')).toBeNull()
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('status').textContent).toContain('DTLS-SRTP')
  })
})
