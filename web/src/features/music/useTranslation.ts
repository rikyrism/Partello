// The lyrics in the reader's language, for laptops, desktops and tablets.
// Servers without a translator answer 404, and the choice is not offered.

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useI18n, type Lang } from '../../i18n'
import { api, ApiError } from '../../lib/api'
import { storage } from '../../lib/storage'
import { useController } from '../../room/context'

/** Lines of a song with their translation. */
export interface Gloss {
  lang: Lang
  lines: Map<string, string>
}

/** A small touch screen. Not from `screen`: Brave makes its size up. A small window on a laptop is still a laptop. */
export const isPhone = () => window.matchMedia('(pointer: coarse) and (max-device-width: 599px), (pointer: coarse) and (max-device-height: 599px)').matches

const INDONESIA = /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/

/** The app opens in English, so people in Indonesia are known by their clock. */
export const defaultTarget = (lang: Lang, zone: string): Lang => (lang === 'en' && INDONESIA.test(zone) ? 'id' : lang)

export function useTranslation(song: number | null) {
  const { slug, token } = useController()
  const { lang } = useI18n()
  const [picked, setPicked] = useState(storage.getTranslation)
  const target = picked ?? defaultTarget(lang, Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [phone] = useState(isPhone)
  const { data, error } = useQuery({
    queryKey: ['translation', song, target],
    queryFn: ({ signal }) => api.translation(slug, token, song!, target, signal),
    enabled: !phone && song !== null && target !== 'off',
    staleTime: Infinity,
    retry: false,
  })
  const gloss = useMemo<Gloss | null>(
    () => (target !== 'off' && data?.lines.length ? { lang: target, lines: new Map(data.lines) } : null),
    [data, target],
  )
  return {
    gloss,
    target,
    offered: !phone && song !== null && !(error instanceof ApiError && error.status === 404),
    pick: (next: Lang | 'off') => {
      storage.setTranslation(next)
      setPicked(next)
    },
  }
}
