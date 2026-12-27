import { cx, hueFor, initials } from '../lib/format'

/** A round initial badge in a soft colour picked from the person's id. */
export function Avatar({ id, name, size = 'md', className }: { id: string; name: string; size?: 'sm' | 'md' | 'lg' | 'tile'; className?: string }) {
  const hue = hueFor(id)
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold',
        size === 'sm' && 'size-7 text-xs',
        size === 'md' && 'size-9 text-sm',
        size === 'tile' && 'size-12 text-lg',
        size === 'lg' && 'size-20 text-2xl',
        className,
      )}
      style={{ background: `hsl(${hue} 85% 92%)`, color: `hsl(${hue} 60% 30%)` }}
    >
      {initials(name)}
    </span>
  )
}
