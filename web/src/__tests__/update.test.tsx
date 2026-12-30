import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { ToastProvider } from '../components/Toast'
import { UpdateNotice } from '../components/UpdateNotice'

const page = (build: string) => `<html><head><script type="module" crossorigin src="/assets/index-${build}.js"></script></head></html>`
const serve = (body: () => Response | Promise<Response>) => vi.stubGlobal('fetch', vi.fn(async () => body()))
const NOTICE = 'A new version of Partello is ready.'

async function open() {
  render(
    <ToastProvider>
      <UpdateNotice />
    </ToastProvider>,
  )
  await act(() => vi.advanceTimersByTimeAsync(0))
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const CHECK = 5 * 60_000

describe('UpdateNotice', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.head.innerHTML = '<script type="module" src="/assets/index-aaa.js"></script>'
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.head.innerHTML = ''
  })

  it('offers a refresh once a new build is out, and keeps offering it', async () => {
    let build = 'aaa'
    serve(() => new Response(page(build)))
    await open()
    await wait(CHECK)
    expect(screen.queryByText(NOTICE)).toBeNull()

    build = 'bbb'
    await wait(CHECK)
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
    await wait(60_000)
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
  })

  it('checks when someone comes back to the tab', async () => {
    serve(() => new Response(page('bbb')))
    await open()
    document.dispatchEvent(new Event('visibilitychange'))
    await wait(0)
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
  })

  it('does not nag about a build that was dismissed', async () => {
    serve(() => new Response(page('bbb')))
    await open()
    await wait(CHECK)
    act(() => screen.getByRole('button', { name: 'Dismiss' }).click())
    await wait(CHECK * 2)
    expect(screen.queryByText(NOTICE)).toBeNull()
  })

  it.each([
    ['offline', () => Promise.reject(new Error('offline'))],
    ['an error page', () => new Response(page('bbb'), { status: 502 })],
    ['a page of something else', () => new Response('<html>Wi-Fi login</html>')],
  ])('stays quiet: %s', async (_name, body) => {
    serve(body)
    await open()
    await wait(CHECK)
    expect(screen.queryByText(NOTICE)).toBeNull()
  })
})
