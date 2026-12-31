import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { htmlLang, useT } from '../../i18n'
import { cx } from '../../lib/format'
import { lineAt, sungShare, wordsOf, type LyricLine } from './song'
import type { Gloss } from './useTranslation'

/** Lines come a moment early, to be read; a word with its own time lights up as it is sung (seconds). */
const WORD_LAG = 0.15

/** Long lines get smaller type instead of a fourth row. */
const fit = (text: string) => (text.length > 60 ? 0.62 : text.length > 42 ? 0.74 : text.length > 28 ? 0.87 : 1)

/**
 * The line being sung, with a highlighter moving over its words, and its
 * neighbours. `time` gives the song's position right now. `gloss` translates
 * the big line, and only that one.
 */
export function Lyrics({
  lines,
  time,
  playing,
  gloss,
  className,
}: {
  lines: LyricLine[]
  time: () => number
  playing: boolean
  gloss?: Gloss | null
  className?: string
}) {
  const t = useT()
  const [index, setIndex] = useState(() => lineAt(lines, time()))
  const current = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    let frame = 0
    const look = () => {
      const now = time()
      const i = lineAt(lines, now)
      setIndex(i)
      const line = lines[i]
      const el = current.current
      // The element of the line before is still there for one frame.
      if (line && el && el.dataset.line === String(i)) {
        el.style.setProperty('--sung', sungShare(lines, i, line.words ? now - WORD_LAG : now).toFixed(4))
      }
    }
    const loop = () => {
      look()
      frame = requestAnimationFrame(loop)
    }
    if (playing) {
      frame = requestAnimationFrame(loop)
      return () => cancelAnimationFrame(frame)
    }
    // Paused: only a jump changes something.
    look()
    const id = setInterval(look, 500)
    return () => clearInterval(id)
  }, [lines, time, playing])

  // In a break the next line waits, not highlighted yet.
  const line = lines[index]
  const singing = !!line?.text
  let shown = index
  if (!singing) {
    shown = lines.findIndex((l, i) => i > index && !!l.text)
    if (shown < 0) shown = lines.length
  }
  let before = Math.min(shown, lines.length) - 1
  while (before >= 0 && !lines[before]!.text) before--
  let after = shown + 1
  while (after < lines.length && !lines[after]!.text) after++
  const main = lines[shown]
  const near = 'jam-lyric-near text-room-muted'

  return (
    <div role="group" aria-label={t('Lyrics')} className={cx('jam-lyrics display', gloss && 'jam-translated', className)}>
      <p className={near}>{lines[before]?.text ?? ''}</p>
      {main ? (
        <p
          key={shown}
          ref={current}
          data-line={shown}
          className={cx('jam-lyric', !singing && 'text-room-muted')}
          style={{ '--fit': fit(main.text), '--sung': 0 } as CSSProperties}
        >
          {wordsOf(main.text).map((w, i) => (
            <span key={i} className={singing ? 'jam-word' : undefined} style={{ '--from': w.from, '--len': w.len } as CSSProperties}>
              {w.word}
              {w.space && ' '}
            </span>
          ))}
        </p>
      ) : (
        <p className="jam-lyric" />
      )}
      {/* Keeps its place on lines without a translation, so nothing jumps. */}
      {gloss && (
        <p key={`gloss ${shown}`} className="jam-gloss" lang={htmlLang(gloss.lang)}>
          {main && gloss.lines.get(main.text)}
        </p>
      )}
      <p className={near}>{lines[after]?.text ?? ''}</p>
    </div>
  )
}
