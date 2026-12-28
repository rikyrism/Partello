import { useState, type CSSProperties } from 'react'
import { cx } from '../../lib/format'

/* The deck in its own units (460 x 440): where the record and the arm sit. */
const RECORD = { x: 210, y: 220, r: 200 }
const PIVOT = { x: 420, y: 62 }
const ARM = 240
/** Distance of the needle from the middle: first groove, last groove, beside the record. */
const START = 186
const END = 92
const REST = 230

const reach = Math.hypot(PIVOT.x - RECORD.x, PIVOT.y - RECORD.y)
const toMiddle = Math.atan2(RECORD.y - PIVOT.y, RECORD.x - PIVOT.x)

/** Degrees the arm (drawn pointing right) turns to put the needle `d` from the middle. */
export function armAngle(d: number): number {
  const cos = (reach ** 2 + ARM ** 2 - d ** 2) / (2 * reach * ARM)
  return ((toMiddle - Math.acos(Math.min(1, Math.max(-1, cos)))) * 180) / Math.PI
}

const share = (n: number, of: number) => `${(n / of) * 100}%`

/** `mqdefault` always exists; the larger one is sharper on a TV but may be missing. */
function Cover({ videoId, fallback }: { videoId: string | null; fallback: string }) {
  const [plain, setPlain] = useState(false)
  if (!videoId && !fallback) return null
  const src = videoId && !plain ? `https://i.ytimg.com/vi/${videoId}/hq720.jpg` : fallback
  return <img src={src} alt="" draggable={false} onError={() => setPlain(true)} className="size-full object-cover" />
}

/** A record player: the song's cover in the middle, the needle where the song is. */
export function Turntable({
  videoId,
  thumbnail,
  playing,
  loaded,
  progress,
  className,
}: {
  /** YouTube id, or null for an uploaded file. */
  videoId: string | null
  thumbnail: string
  playing: boolean
  loaded: boolean
  /** 0 to 1 through the song. */
  progress: number
  className?: string
}) {
  const angle = armAngle(loaded ? START + (END - START) * Math.min(1, Math.max(0, progress)) : REST)
  return (
    <div aria-hidden="true" className={cx('relative aspect-[460/440]', className)}>
      <div
        className="jam-record absolute rounded-full"
        style={{
          left: share(RECORD.x - RECORD.r, 460),
          top: share(RECORD.y - RECORD.r, 440),
          width: share(RECORD.r * 2, 460),
        }}
      >
        <div className={cx('jam-spin absolute inset-0 rounded-full', !playing && 'is-still')}>
          <div className="jam-grooves absolute inset-0 rounded-full" />
          <div className="absolute inset-[31%] overflow-hidden rounded-full bg-sun">
            <Cover key={videoId ?? thumbnail} videoId={videoId} fallback={thumbnail} />
          </div>
        </div>
        {/* The light stays where the lamp is while the record turns under it. */}
        <div className="jam-light absolute inset-0 rounded-full" />
        <div className="absolute inset-[48.6%] rounded-full bg-[#e9ebf3] shadow-[0_1px_2px_rgb(0_0_0/0.5)]" />
      </div>
      <svg viewBox="0 0 460 440" className="absolute inset-0 size-full overflow-visible">
        <circle cx={PIVOT.x} cy={PIVOT.y} r="34" className="fill-raised stroke-room-line" strokeWidth="1.5" />
        <g className="jam-arm" style={{ '--arm': `${angle}deg`, transformOrigin: `${PIVOT.x}px ${PIVOT.y}px` } as CSSProperties}>
          {/* The lamp hangs above, so the shadow stays below the arm as it turns. */}
          <path
            d={`M${PIVOT.x} ${PIVOT.y}h${ARM}`}
            stroke="#000"
            strokeOpacity="0.2"
            strokeWidth="9"
            strokeLinecap="round"
            className="jam-arm-shadow"
          />
          <g transform={`translate(${PIVOT.x} ${PIVOT.y})`}>
            <rect x="-44" y="-11" width="26" height="22" rx="5" fill="#5b6178" />
            <path d={`M-22 0H${ARM - 34}`} stroke="#8f96ad" strokeWidth="9" strokeLinecap="round" />
            <path d={`M-22 -1.5H${ARM - 34}`} stroke="#e9ebf3" strokeWidth="4" strokeLinecap="round" />
            <g transform={`translate(${ARM - 36} 0) rotate(20)`}>
              <rect x="-6" y="-9" width="44" height="18" rx="4" fill="#c9cede" stroke="#8f96ad" strokeWidth="1.5" />
              <rect x="25" y="-9" width="9" height="18" rx="2" fill="#ffc93c" />
              <path d="M10 10v9" stroke="#e9ebf3" strokeWidth="4" strokeLinecap="round" />
            </g>
          </g>
        </g>
        <circle cx={PIVOT.x} cy={PIVOT.y} r="15" fill="#c9cede" />
        <circle cx={PIVOT.x} cy={PIVOT.y} r="6" fill="#8f96ad" />
      </svg>
    </div>
  )
}
