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

/** For a song that is in the chosen language already, so every song says something. */
export const otherTarget = (target: Lang, zone: string): Lang | null => (target !== 'en' ? 'en' : INDONESIA.test(zone) ? 'id' : null)

/** One language of a song. A failure is mostly a moment's; a refusal stays one. */
function useLines(song: number | null, target: Lang | null) {
  const { slug, token } = useController()
  return useQuery({
    queryKey: ['translation', song, target],
    queryFn: ({ signal }) => api.translation(slug, token, song!, target!, signal),
    enabled: song !== null && target !== null,
    staleTime: Infinity,
    retry: (failures, err) => failures < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500),
  })
}

export function useTranslation(song: number | null) {
  const { lang } = useI18n()
  const [picked, setPicked] = useState(storage.getTranslation)
  const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [phone] = useState(isPhone)
  const target = picked ?? defaultTarget(lang, zone)
  const wanted = phone || target === 'off' ? null : target
  const { data: first, error } = useLines(song, wanted)
  const other = wanted && first?.same ? otherTarget(wanted, zone) : null
  const { data: second } = useLines(song, other)
  const shown = other ?? wanted
  const lines = (other ? second : first)?.lines
  const gloss = useMemo<Gloss | null>(() => (shown && lines?.length ? { lang: shown, lines: new Map(lines) } : null), [shown, lines])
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
