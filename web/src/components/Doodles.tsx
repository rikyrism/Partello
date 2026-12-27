// Partello's small cast: round "couch friends" drawn in one hand. Every
// doodle uses the same 2.5px ink stroke, round caps and flat blue / yellow /
// mint fills, so they read as one family wherever they appear (empty states,
// the join gate, the 404, the landing page). Decorative: always aria-hidden.

import { cx } from '../lib/format'

// Fixed outline colour: the doodles read the same on light and dark grounds.
const INK = '#14172b'
const S = { stroke: INK, strokeWidth: 2.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

/** How a friend moves (see "Doodles" in index.css); without one they only breathe and blink. */
type Act = 'fidget' | 'munch' | 'doze' | 'wave' | 'peek' | 'sad'

function Friend({
  x,
  y,
  fill,
  mood = 'smile',
  s = 1,
  act,
}: {
  x: number
  y: number
  fill: string
  mood?: 'smile' | 'wow' | 'sleepy'
  s?: number
  act?: Act
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <g className={act ? `friend act-${act}` : 'friend'}>
        <path d="M-20 22C-22 -4-12-22 0-22S22-4 20 22Z" fill={fill} {...S} />
        {mood === 'sleepy' && (
          <g className="friend-asleep">
            <path d="M-9-4q3 3 6 0" fill="none" {...S} />
            <path d="M3-4q3 3 6 0" fill="none" {...S} />
          </g>
        )}
        <g className={mood === 'sleepy' ? 'friend-startled' : 'friend-eyes'}>
          <circle cx="-6" cy="-5" r="2.4" fill={INK} />
          <circle cx="6" cy="-5" r="2.4" fill={INK} />
        </g>
        {mood === 'wow' ? <ellipse className="friend-mouth" cx="0" cy="5" rx="3.2" ry="4" fill={INK} /> : <path d="M-5 3q5 5 10 0" fill="none" {...S} />}
        <circle cx="-12" cy="2" r="2.6" fill="#ff9db0" opacity="0.7" />
        <circle cx="12" cy="2" r="2.6" fill="#ff9db0" opacity="0.7" />
      </g>
    </g>
  )
}

/** One friend alone, for moments where they move around the page. */
export function FriendFace({ className }: { className?: string }) {
  return (
    <svg viewBox="-23 -25 46 50" className={cx('h-auto', className)} aria-hidden="true">
      <Friend x={0} y={0} fill="var(--color-sun)" />
    </svg>
  )
}

/** Three friends on a couch sharing popcorn. */
export function CouchFriends({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 240 150" className={cx('h-auto', className)} aria-hidden="true">
      <path d="M22 70q0-18 18-18h160q18 0 18 18v18H22Z" fill="var(--color-brand-soft)" {...S} />
      <Friend x={74} y={74} fill="var(--color-sun)" act="fidget" />
      <Friend x={166} y={74} fill="#8fe0bd" mood="sleepy" act="doze" />
      <Friend x={120} y={70} fill="#9fb2ff" mood="wow" s={1.05} act="munch" />
      <g className="snore" fill="none" stroke={INK} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M172 44h6l-6 7h6" />
        <path d="M184 34h7l-7 8h7" />
      </g>
      <path d="M12 96q0-12 12-12h192q12 0 12 12v22q0 8-8 8H20q-8 0-8-8Z" fill="var(--color-brand)" {...S} />
      <path d="M40 126v12M200 126v12" {...S} />
      {/* One piece for blue, one thrown to yellow. */}
      <circle className="corn-up" cx="120" cy="84" r="4" fill="var(--color-sun-soft)" {...S} strokeWidth={2} />
      <circle className="corn-over" cx="120" cy="84" r="4" fill="var(--color-sun-soft)" {...S} strokeWidth={2} />
      <g transform="translate(120 88)">
        <path d="M-13-6h26l-4 20h-18Z" fill="#fff" {...S} />
        <path d="M-7-6l2 20M1-6v20M8-6l-2 20" stroke="#ff7a7a" strokeWidth="2.5" />
        <circle cx="-8" cy="-9" r="4.5" fill="var(--color-sun-soft)" {...S} />
        <circle cx="1" cy="-11" r="5" fill="var(--color-sun-soft)" {...S} />
        <circle cx="9" cy="-8" r="4.5" fill="var(--color-sun-soft)" {...S} />
      </g>
    </svg>
  )
}

/** One friend holding an empty popcorn bucket: nothing queued yet. */
export function EmptyBucket({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 110" className={cx('h-auto', className)} aria-hidden="true">
      <ellipse cx="60" cy="100" rx="40" ry="5" fill="var(--color-room-line)" />
      <Friend x={60} y={64} fill="#9fb2ff" mood="wow" s={1.3} act="sad" />
      <g transform="translate(60 84) rotate(-8)">
        <g className="bucket-shake">
        <path d="M-15-8h30l-5 22h-20Z" fill="#fff" {...S} />
        <path d="M-8-8l2 22M0-8v22M8-8l-2 22" stroke="#ff7a7a" strokeWidth="2.5" />
        </g>
      </g>
    </svg>
  )
}

/** A friend waving from behind a speech bubble: say hello first. */
export function HelloBubble({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 110" className={cx('h-auto', className)} aria-hidden="true">
      <ellipse cx="60" cy="100" rx="38" ry="5" fill="var(--color-room-line)" />
      <Friend x={48} y={68} fill="var(--color-sun)" s={1.25} />
      <path className="arm-r" d="M70 58q10-10 14-22" fill="none" {...S} />
      <path d="M70 14h36a8 8 0 0 1 8 8v12a8 8 0 0 1-8 8H86l-8 7v-7h-8a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8z" fill="#fff" {...S} />
      <circle className="typing" style={{ animationDelay: '0ms' }} cx="78" cy="28" r="2.4" fill={INK} />
      <circle className="typing" style={{ animationDelay: '160ms' }} cx="88" cy="28" r="2.4" fill={INK} />
      <circle className="typing" style={{ animationDelay: '320ms' }} cx="98" cy="28" r="2.4" fill={INK} />
    </svg>
  )
}

/** A friend peering at a TV showing static: page or room not found. */
export function LostTv({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 220 150" className={cx('h-auto', className)} aria-hidden="true">
      <ellipse cx="110" cy="140" rx="80" ry="6" fill="var(--color-line)" />
      <path d="M100 26l-16-18M120 26l16-18" {...S} />
      <rect x="40" y="26" width="140" height="96" rx="18" fill="var(--color-brand)" {...S} />
      <rect x="54" y="38" width="112" height="72" rx="10" fill="#fff" {...S} />
      <path className="static-noise" d="M64 56h30M104 56h52M64 72h20M94 72h44M148 72h8M64 88h56M130 88h26" stroke="var(--color-room-line)" strokeWidth="5" strokeLinecap="round" />
      <path d="M70 122l-8 12M150 122l8 12" {...S} />
      <Friend x={186} y={112} fill="var(--color-sun)" mood="wow" s={0.95} act="peek" />
    </svg>
  )
}

/** A friend with a key: this room has a PIN. */
export function KeyFriend({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 110" className={cx('h-auto', className)} aria-hidden="true">
      <ellipse cx="60" cy="100" rx="38" ry="5" fill="var(--color-room-line)" />
      <Friend x={50} y={66} fill="#8fe0bd" s={1.25} />
      <g transform="translate(86 58) rotate(-30)">
        <g className="key-jingle">
        <circle cx="0" cy="0" r="9" fill="var(--color-sun)" {...S} />
        <circle cx="0" cy="0" r="3" fill="#fff" {...S} />
        <path d="M9 0h20M22 0v7M28 0v5" fill="none" {...S} />
        </g>
      </g>
    </svg>
  )
}

/** Two friends waving hello: come on in. */
export function WavingFriends({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 200 130" className={cx('h-auto', className)} aria-hidden="true">
      <ellipse cx="100" cy="120" rx="78" ry="6" fill="rgb(20 23 43 / 0.18)" />
      <g className="arm-l">
        <path d="M44 62q-14-10-12-28" fill="none" {...S} stroke="#fff" />
        <circle cx="32" cy="32" r="6" fill="var(--color-sun)" {...S} />
      </g>
      <g className="arm-r">
        <path d="M156 62q14-10 12-28" fill="none" {...S} stroke="#fff" />
        <circle cx="168" cy="32" r="6" fill="#8fe0bd" {...S} />
      </g>
      <Friend x={70} y={88} fill="var(--color-sun)" s={1.35} act="wave" />
      <Friend x={130} y={88} fill="#8fe0bd" mood="wow" s={1.35} act="wave" />
      <path d="M100 30l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" fill="#fff" {...S} />
    </svg>
  )
}
