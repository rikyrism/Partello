// Browser storage that never throws (private mode, blocked site data).
//   localStorage:   display name, host keys (survive restarts)
//   sessionStorage: per-tab session token (each tab is its own participant)

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

const NAME_KEY = 'partello:name'
const hostKey = (slug: string) => `partello:host:${slug}`
const sessionKey = (slug: string) => `partello:session:${slug}`
const pinKey = (slug: string) => `partello:pin:${slug}`
const SOUNDS_KEY = 'partello:chat-sounds'

export interface StoredSession {
  token: string
  participantId: string
  /** The name this tab joined with; used to rejoin after the server forgets us. */
  displayName?: string
  /** Room PIN this tab entered (tab-only storage), for the same silent rejoin. */
  pin?: string
}

export const storage = {
  /** Chat sounds are on unless this device turned them off. */
  getChatSounds: () => safe(() => localStorage.getItem(SOUNDS_KEY) !== 'off', true),
  setChatSounds: (on: boolean) => safe(() => localStorage.setItem(SOUNDS_KEY, on ? 'on' : 'off'), undefined),

  getName: () => safe(() => localStorage.getItem(NAME_KEY) ?? '', ''),
  setName: (name: string) => safe(() => localStorage.setItem(NAME_KEY, name), undefined),

  getHostKey: (slug: string) => safe(() => localStorage.getItem(hostKey(slug)) ?? sessionStorage.getItem(hostKey(slug)), null),
  setHostKey: (slug: string, key: string) => safe(() => localStorage.setItem(hostKey(slug), key), undefined),
  clearHostKey: (slug: string) =>
    safe(() => {
      localStorage.removeItem(hostKey(slug))
      sessionStorage.removeItem(hostKey(slug))
    }, undefined),
  /**
   * A host key from a link. Anyone can write such a link, so it never replaces
   * the key kept here; it is kept for good once the server accepted it.
   */
  offerHostKey: (slug: string, key: string) =>
    safe(() => {
      if (!localStorage.getItem(hostKey(slug))) sessionStorage.setItem(hostKey(slug), key)
    }, undefined),

  getSession: (slug: string): StoredSession | null =>
    safe(() => {
      const raw = sessionStorage.getItem(sessionKey(slug))
      return raw ? (JSON.parse(raw) as StoredSession) : null
    }, null),
  setSession: (slug: string, s: StoredSession) =>
    safe(() => sessionStorage.setItem(sessionKey(slug), JSON.stringify(s)), undefined),
  clearSession: (slug: string) => safe(() => sessionStorage.removeItem(sessionKey(slug)), undefined),

  /**
   * The room PIN as known on this device (set by the host here, or entered to
   * join). The server keeps only a hash, so this is what invitations can show.
   */
  getRoomPin: (slug: string) => safe(() => localStorage.getItem(pinKey(slug)), null),
  setRoomPin: (slug: string, pin: string | null) =>
    safe(() => (pin ? localStorage.setItem(pinKey(slug), pin) : localStorage.removeItem(pinKey(slug))), undefined),
}
