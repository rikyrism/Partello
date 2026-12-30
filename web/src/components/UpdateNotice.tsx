import { useEffect } from 'react'
import { translate } from '../i18n'
import { newBuild } from '../lib/build'
import { useToast } from './Toast'

const CHECK_EVERY_MS = 5 * 60_000

/**
 * Offers a refresh when a new version is out. Never reloads by itself: that
 * could interrupt a film, an upload or something being typed.
 */
export function UpdateNotice() {
  const toast = useToast()
  useEffect(() => {
    let told: string | null = null
    const check = async () => {
      if (document.hidden) return
      const build = await newBuild()
      if (!build || build === told) return
      told = build
      toast(translate('A new version of Partello is ready.'), 'info', {
        label: translate('Refresh'),
        onClick: () => location.reload(),
        stay: true,
      })
    }
    const now = () => void check()
    const timer = setInterval(now, CHECK_EVERY_MS)
    document.addEventListener('visibilitychange', now)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', now)
    }
  }, [toast])
  return null
}
