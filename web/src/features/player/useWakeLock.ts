import { useEffect } from 'react'

/**
 * Keeps the screen awake while `on` (a film is playing), so phones do not dim
 * and lock halfway through. Browsers drop the lock when the tab is hidden, so
 * it is asked for again when the tab comes back. Does nothing where the
 * Screen Wake Lock API is missing.
 */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let stopped = false
    const request = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return
      try {
        const next = await navigator.wakeLock.request('screen')
        if (stopped) void next.release()
        else lock = next
      } catch {
        // Refused (battery saver, no permission): the screen may dim as usual.
      }
    }
    void request()
    document.addEventListener('visibilitychange', request)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', request)
      void lock?.release()
    }
  }, [on])
}
