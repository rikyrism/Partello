import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { api, ApiError } from '../lib/api'
import { Button } from '../components/Button'
import { Wordmark } from '../components/Wordmark'
import { msg, useT } from '../i18n'
import { ThemeSwitch } from '../components/ThemeSwitch'
import { LanguageSwitch } from '../i18n/LanguageSwitch'

const ORIGIN = typeof window === 'undefined' ? '' : window.location.origin

const ENDPOINTS: { method: string; path: string; what: string; body?: string; reply: string }[] = [
  {
    method: 'POST',
    path: '/api/v1/rooms',
    what: msg('Create a room, optionally already playing a video.'),
    body: '{ "name": "Launch party", "video_url": "https://youtu.be/dQw4w9WgXcQ", "settings": { "control_mode": "everyone" } }',
    reply: '201 { room, invite_url, host_key, host_url }',
  },
  {
    method: 'GET',
    path: '/api/v1/rooms/{slug}',
    what: msg('What is playing, the queue, and how many people are in.'),
    reply: '200 { room, participant_count, now_playing, status, position, queue }',
  },
  {
    method: 'POST',
    path: '/api/v1/rooms/{slug}/play',
    what: msg('Replace the current video for everyone, right now.'),
    body: '{ "url": "https://www.youtube.com/watch?v=9bZkp7q19f0" }',
    reply: msg('200 room status'),
  },
  {
    method: 'POST',
    path: '/api/v1/rooms/{slug}/queue',
    what: msg('Append up to 50 videos to the queue.'),
    body: '{ "items": [{ "url": "https://youtu.be/kJQP7kiw5Fk" }] }',
    reply: msg('200 room status'),
  },
]

export function Developers() {
  const t = useT()
  return (
    <div className="min-h-dvh bg-paper text-ink">
      <header className="sticky top-0 z-40 border-b border-line/80 bg-paper/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1320px] items-center gap-3 px-4 sm:gap-4 sm:px-8">
          <Link to="/" className="text-lead" aria-label={t('Partello home')}>
            <Wordmark />
          </Link>
          <span className="hidden rounded-full bg-brand-soft px-2.5 py-0.5 text-small font-bold text-brand-ink sm:inline">API</span>
          <nav className="ml-auto flex min-w-0 items-center gap-1 text-base font-semibold sm:gap-2">
            <a href="#key" className="hidden rounded-full px-3 py-2 whitespace-nowrap min-[400px]:inline text-muted hover:bg-surface hover:text-ink">
              {t('Get a key')}
            </a>
            <a href="/api/openapi.yaml" className="hidden rounded-full px-3 py-2 text-muted hover:bg-surface hover:text-ink sm:inline">
              OpenAPI
            </a>
            <LanguageSwitch />
            <ThemeSwitch />
          </nav>
        </div>
      </header>
      <main className="mx-auto grid max-w-[1320px] gap-14 px-5 py-16 sm:px-8 lg:grid-cols-12 lg:py-24">
        <div className="min-w-0 lg:col-span-7">
          <h1 className="display text-heading sm:text-[3rem]">{t('The Partello API')}</h1>
          <p className="mt-6 max-w-[58ch] text-lead text-muted">
            {t(
              'Open watch-party rooms from your own product. Your server creates the room and picks the video; your users get a link to a Partello room that is already playing, with chat and calls built in.',
            )}
          </p>
          <p className="mt-4 max-w-[58ch] text-body text-muted">
            {t('Keys are server-side secrets. Send them as')} <code className="rounded-md bg-surface px-1.5 py-0.5 text-[0.9em] text-ink">Authorization: Bearer ptk_…</code>{' '}
            {t('from your backend, never from browser code. Each key can manage only the rooms it created and makes up to 60 calls a minute.')}
          </p>

          <h2 className="mt-14 text-heading font-extrabold tracking-[-0.02em]">{t('Endpoints')}</h2>
          <ul className="mt-6 flex flex-col gap-3">
            {ENDPOINTS.map((e) => (
              <li key={e.method + e.path} className="rounded-2xl border border-line bg-paper p-5 shadow-soft">
                <p className="flex flex-wrap items-baseline gap-3">
                  <span className={e.method === 'GET' ? 'rounded-full bg-mint-soft px-2.5 py-0.5 text-small font-bold text-mint-ink' : 'rounded-full bg-brand-soft px-2.5 py-0.5 text-small font-bold text-brand-ink'}>{e.method}</span>
                  <code className="text-[0.9375rem] font-semibold">{e.path}</code>
                </p>
                <p className="mt-3 text-muted">{t(e.what)}</p>
                {e.body && <Code>{e.body}</Code>}
                <p className="mt-3 text-[0.9375rem] text-muted">{t('Returns {reply}', { reply: t(e.reply) })}</p>
              </li>
            ))}
          </ul>

          <h2 className="mt-14 text-heading font-extrabold tracking-[-0.02em]">{t('Hosting a room you created')}</h2>
          <p className="mt-4 max-w-[58ch] text-muted">
            <code className="rounded-md bg-surface px-1.5 py-0.5 text-[0.9em] text-ink">host_url</code> {t("carries the room's host key after")}{' '}
            <code className="rounded-md bg-surface px-1.5 py-0.5 text-[0.9em] text-ink">#host=</code>. {t('Whoever opens it becomes the host. Give it only to the person who should run the room; share')}{' '}
            <code className="rounded-md bg-surface px-1.5 py-0.5 text-[0.9em] text-ink">invite_url</code> {t('with everyone else.')}
          </p>

          <h2 className="mt-14 text-heading font-extrabold tracking-[-0.02em]">{t('Errors')}</h2>
          <p className="mt-4 max-w-[58ch] text-muted">
            {t('Errors are JSON:')} <code className="rounded-md bg-surface px-1.5 py-0.5 text-[0.9em] text-ink">{'{ "error": { "code", "message" } }'}</code>. {t('Codes include')}{' '}
            <code>unauthorized</code>, <code>room_not_found</code>, <code>invalid_video</code>, <code>validation_failed</code>,{' '}
            <code>rate_limited</code>. {t('The full schema is in the')}{' '}
            <a className="text-brand underline" href="/api/openapi.yaml">
              {t('OpenAPI document')}
            </a>
            .
          </p>
        </div>
        <aside className="min-w-0 lg:col-span-4 lg:col-start-9">
          <KeyForm />
        </aside>
      </main>
    </div>
  )
}

function Code({ children }: { children: ReactNode }) {
  return (
    <pre className="mt-3 overflow-x-auto rounded-lg bg-stage p-4 text-[0.875rem] leading-relaxed text-[#dfe4ff]">
      <code>{children}</code>
    </pre>
  )
}

function KeyForm() {
  const t = useT()
  const [label, setLabel] = useState('')
  const [copied, setCopied] = useState(false)
  const create = useMutation({ mutationFn: (l: string) => api.createApiKey(l) })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (label.trim()) create.mutate(label.trim())
  }

  const key = create.data?.api_key
  return (
    <div id="key" className="sticky top-24 scroll-mt-24 rounded-[1.5rem] border border-line bg-paper shadow-lift">
      <div className="p-6">
        <h2 className="text-lead font-extrabold">{t('Get an API key')}</h2>
        {key ? (
          <div className="mt-5 flex flex-col gap-4">
            <p className="text-muted">{t('Copy it now. For your safety it is shown only once and Partello keeps just a fingerprint of it.')}</p>
            <code className="block rounded-xl bg-surface p-3 text-[0.9375rem] break-all">{key}</code>
            <Button
              tone="dark"
              variant="ink"
              icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(key)
                  setCopied(true)
                } catch {
                  // Clipboard blocked: the key is still selectable on screen.
                  setCopied(false)
                }
              }}
            >
              {copied ? t('Copied') : t('Copy key')}
            </Button>
            <Code>{`curl -X POST ${ORIGIN}/api/v1/rooms \\
  -H "Authorization: Bearer ${key.slice(0, 10)}…" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Movie night"}'`}</Code>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-5 flex flex-col gap-3" noValidate>
            <label htmlFor="key-label" className="text-small font-semibold">{t('What is it for?')}</label>
            <input
              id="key-label"
              value={label}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('My Discord bot')}
              className="h-12 rounded-xl border border-line px-4 placeholder:text-muted focus:border-brand focus:shadow-[0_0_0_4px_var(--color-brand-soft)] focus:outline-none"
            />
            {create.error && (
              <p role="alert" className="text-small font-medium text-danger">
                {create.error instanceof ApiError ? create.error.message : t('Could not create a key')}
              </p>
            )}
            <Button type="submit" tone="dark" loading={create.isPending} disabled={!label.trim()}>
              {t('Create key')}
            </Button>
            <p className="text-small text-muted">{t('Five keys per hour per network. Free during the beta.')}</p>
          </form>
        )}
      </div>
    </div>
  )
}
