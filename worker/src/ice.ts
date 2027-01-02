// The servers that help a call connect: STUN, and TURN for mobile data.
import type { Env } from './env'

/** Kept for three of the six hours that the credentials are valid. */
let kept: { at: number; servers: object[] } | null = null

const list = (s?: string) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

export async function iceServers(env: Env): Promise<object[]> {
  const out: object[] = [{ urls: env.STUN_URLS ? list(env.STUN_URLS) : ['stun:stun.l.google.com:19302'] }]
  if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_API_TOKEN) {
    if (!kept || Date.now() - kept.at > 3 * 3600_000) {
      const servers = await turn(env.CLOUDFLARE_TURN_KEY_ID, env.CLOUDFLARE_TURN_API_TOKEN)
      if (servers) kept = { at: Date.now(), servers }
    }
    out.push(...(kept?.servers ?? []))
  } else if (list(env.TURN_URLS).length && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    out.push({ urls: list(env.TURN_URLS), username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL })
  }
  return out
}

/** Short-lived relay credentials from Cloudflare Realtime. */
async function turn(id: string, token: string): Promise<object[] | null> {
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{"ttl":21600}',
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) return null
    const { iceServers } = (await res.json()) as { iceServers: { urls: string[]; username?: string; credential?: string }[] }
    return iceServers
      .filter((s) => s.username && s.credential)
      .map((s) => ({ ...s, urls: s.urls.filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length)
  } catch {
    return null
  }
}
