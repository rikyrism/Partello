import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../lib/format'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'ink'
type Size = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  loading?: boolean
  icon?: ReactNode
  /** Kept for call sites; the room and the public pages share one light look. */
  tone?: 'light' | 'dark'
}

const base =
  'inline-flex items-center justify-center gap-2 rounded-full font-semibold select-none whitespace-nowrap ' +
  'transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] ' +
  'disabled:opacity-45 disabled:active:scale-100'

const sizes: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-[0.9375rem]',
  md: 'h-11 px-5 text-base',
  lg: 'h-13 px-7 text-[1.0625rem]',
}

const variants: Record<Variant, string> = {
  primary: 'bg-brand text-white shadow-[0_1px_2px_rgb(35_64_224/0.3),0_6px_16px_-4px_rgb(51_85_255/0.45)] hover:bg-brand-deep',
  ink: 'bg-ink text-paper hover:opacity-90',
  secondary: 'bg-raised text-ink hover:bg-room-line',
  ghost: 'bg-transparent text-ink hover:bg-raised',
  danger: 'bg-danger text-white hover:bg-[#d13438]',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  // `tone` is accepted for older call sites and ignored: every surface is light.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  { variant = 'primary', size = 'md', loading, icon, tone, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      className={cx(base, sizes[size], variants[variant], className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  )
})

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cx('size-4 animate-spin', className)} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

/** Round icon-only button; `label` is required for screen readers. */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; tone?: 'light' | 'dark'; size?: 'sm' | 'md' }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
>(function IconButton({ label, active, tone, size = 'md', className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.94] disabled:opacity-40',
        size === 'md' ? 'size-11' : 'size-9',
        active ? 'bg-brand-soft text-brand' : 'bg-raised text-ink hover:bg-room-line',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
})
