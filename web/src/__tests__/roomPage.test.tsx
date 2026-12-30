import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { RoomPage } from '../pages/RoomPage'
import { room } from './fixtures'

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const summary = (over: object) => ({ room: { ...room, ...over }, participant_count: 1, is_full: false })

function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/r/abcdefghijkm']}>
        <Routes>
          <Route path="/r/:slug" element={<RoomPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the join page', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('follows a new room name and PIN without a reload', async () => {
    let now = summary({ name: 'Old name', has_password: false })
    vi.stubGlobal('fetch', vi.fn(async () => answer(now)))
    open()
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(screen.getByText('Old name')).toBeInTheDocument()
    expect(screen.queryByLabelText('Room PIN')).toBeNull()

    now = summary({ name: 'New name', has_password: true })
    await act(() => vi.advanceTimersByTimeAsync(4000))
    expect(screen.getByText('New name')).toBeInTheDocument()
    expect(screen.getByLabelText('Room PIN')).toBeInTheDocument()

    now = summary({ name: 'New name', has_password: false })
    await act(() => vi.advanceTimersByTimeAsync(4000))
    expect(screen.queryByLabelText('Room PIN')).toBeNull()
  })

  it('stops asking about a room that is gone', async () => {
    const fetch = vi.fn(async () => answer({ error: { code: 'room_not_found', message: 'gone' } }, 404))
    vi.stubGlobal('fetch', fetch)
    open()
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(screen.getByText("This room doesn't exist")).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
