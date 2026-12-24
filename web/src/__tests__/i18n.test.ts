import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { id } from '../i18n/id'
import { zh } from '../i18n/zh'
import { translate } from '../i18n'
import { GENRES } from '../pages/landing/genres'
import { TRENDING_GENRES } from '../pages/landing/trending'
import { describeChange } from '../room/store'

const SRC = join(__dirname, '..')
const CALL = /\b(?:t|translate|msg)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) && name !== 'id.ts' && name !== 'zh.ts' ? [path] : []
  })
}

for (const [language, dict] of [
  ['Indonesian', id],
  ['Chinese', zh],
] as const) {
describe(`${language} translations`, () => {
  it('cover every string marked for translation in the source', () => {
    const missing: string[] = []
    for (const file of sourceFiles(SRC)) {
      for (const m of readFileSync(file, 'utf8').matchAll(CALL)) {
        const text = (m[1] ?? m[2] ?? '').replace(/\\'/g, "'").replace(/\\"/g, '"')
        if (!(text in dict)) missing.push(`${file.replace(SRC, '')}: ${text}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('cover genre names, device names and chat notes', () => {
    for (const g of GENRES) expect(dict[g.name], g.name).toBeTruthy()
    for (const name of TRENDING_GENRES) expect(dict[name], name).toBeTruthy()
    expect(dict.microphone).toBeTruthy()
    const base = { id: 'x', display_name: 'Nita', is_host: false, connected: true, joined_at: 0, voice: null }
    const notes = [
      ...describeChange(base, { ...base, is_host: true, voice: { muted: true, camera: true } }, false),
      ...describeChange(base, { ...base, is_host: true, voice: { muted: true, camera: true } }, true),
    ]
    for (const n of notes) expect(dict[n.text], n.text).toBeTruthy()
  })

  it('keep placeholders intact', () => {
    for (const [en, idText] of Object.entries(dict)) {
      const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',')
      expect(vars(idText), en).toBe(vars(en))
    }
  })

  it('interpolate and fall back to English', () => {
    expect(translate('{n} unread', { n: 3 }, 'id')).toBe('3 belum dibaca')
    expect(translate('{n} unread', { n: 3 }, 'en')).toBe('3 unread')
    expect(translate('Not in the dictionary', undefined, 'id')).toBe('Not in the dictionary')
  })
})
}

describe('Chinese', () => {
  it('translates and falls back to English', () => {
    expect(translate('{n} unread', { n: 3 }, 'zh')).toBe('3 条未读')
    expect(translate('The queue is full (50 videos)', undefined, 'zh')).toBe('队列已满（50 个视频）')
    expect(translate('Not in the dictionary', undefined, 'zh')).toBe('Not in the dictionary')
  })

  it('has no entries the Indonesian dictionary lacks, and the reverse', () => {
    expect(Object.keys(zh).filter((k) => !(k in id))).toEqual([])
    expect(Object.keys(id).filter((k) => !(k in zh))).toEqual([])
  })
})
