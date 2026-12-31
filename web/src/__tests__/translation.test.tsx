import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Lyrics } from '../features/music/Lyrics'
import { defaultTarget, isPhone, otherTarget } from '../features/music/useTranslation'

const lines = [
  { at: 0, text: '하나' },
  { at: 10, text: '둘' },
  { at: 20, text: 'yeah' },
]
const gloss = { lang: 'id' as const, lines: new Map([['하나', 'Satu'], ['둘', 'Dua']]) }

describe('translation of the lyrics', () => {
  it('shows only under the line being sung, and goes with it', () => {
    const at = (now: number) => <Lyrics key={now} lines={lines} time={() => now} playing={false} gloss={gloss} />
    const { rerender } = render(at(1))
    expect(screen.getByText('Satu')).toHaveAttribute('lang', 'id')
    expect(screen.queryByText('Dua')).toBeNull()
    rerender(at(11))
    expect(screen.getByText('Dua')).toBeInTheDocument()
    expect(screen.queryByText('Satu')).toBeNull()
    rerender(at(21))
    expect(screen.queryByText('Dua')).toBeNull()
  })

  it('leaves the lyrics alone without one', () => {
    const { container } = render(<Lyrics lines={lines} time={() => 1} playing={false} />)
    expect(container.querySelector('.jam-gloss')).toBeNull()
  })
})

describe('defaultTarget', () => {
  it.each([
    ['zh', 'Asia/Jakarta', 'zh'],
    ['id', 'Europe/Berlin', 'id'],
    ['en', 'Asia/Jakarta', 'id'],
    ['en', 'Asia/Makassar', 'id'],
    ['en', 'Europe/London', 'en'],
  ] as const)('app in %s, clock of %s: %s', (lang, zone, target) => {
    expect(defaultTarget(lang, zone)).toBe(target)
  })
})

describe('otherTarget', () => {
  it.each([
    ['id', 'Asia/Jakarta', 'en'],
    ['zh', 'Asia/Shanghai', 'en'],
    ['en', 'Asia/Jakarta', 'id'],
    ['en', 'Europe/London', null],
  ] as const)('a song already in %s, clock of %s: %s', (target, zone, other) => {
    expect(otherTarget(target, zone)).toBe(other)
  })
})

describe('isPhone', () => {
  afterEach(() => vi.unstubAllGlobals())
  it.each([
    ['iPhone', 393, 852, true, true],
    ['big phone on its side', 932, 430, true, true],
    ['iPad mini', 744, 1133, true, false],
    ['small window on a laptop', 700, 480, false, false],
  ])('%s', (_, width, height, touch, phone) => {
    // Enough of a browser to answer the query.
    const holds = (rule: string) => {
      const max = /max-device-(width|height): (\d+)px/.exec(rule)
      return rule.includes('pointer: coarse') ? touch : !!max && (max[1] === 'width' ? width : height) <= Number(max[2])
    }
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.split(',').some((all) => all.split(' and ').every(holds)) }))
    // Brave says this of every screen.
    vi.stubGlobal('screen', { width: 1280, height: 800 })
    expect(isPhone()).toBe(phone)
  })
})
