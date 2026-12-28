// The room rules (Rust, compiled to WebAssembly) and the errors they return.
import wasm from '../pkg/core_bg.wasm'
import { initSync } from '../pkg/core.js'

initSync({ module: wasm })
export * from '../pkg/core.js'

export interface ErrorShape {
  status: number
  code: string
  message: string
}

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const errors = {
  unauthorized: () => new AppError(401, 'unauthorized', 'your session is invalid or expired'),
  notFound: () => new AppError(404, 'room_not_found', 'room not found'),
  limited: () => new AppError(429, 'rate_limited', 'too many requests, slow down'),
  validation: (m: string, status = 422) => new AppError(status, 'validation_failed', m),
  forbidden: (m: string) => new AppError(403, 'forbidden', m),
  conflict: (m: string) => new AppError(409, 'conflict', m),
  video: (m: string) => new AppError(422, 'invalid_video', m),
  unavailable: (m: string) => new AppError(503, 'unavailable', m),
}

/** Errors from Rust arrive as JSON strings; anything unknown is internal. */
export function shapeOf(err: unknown): ErrorShape {
  if (err instanceof AppError) return { status: err.status, code: err.code, message: err.message }
  if (typeof err === 'string') {
    try {
      return JSON.parse(err) as ErrorShape
    } catch {
      /* not ours */
    }
  }
  console.error('internal error', err instanceof Error ? (err.stack ?? err.message) : typeof err)
  return { status: 500, code: 'internal', message: 'internal error' }
}

/** Error classes do not survive calls between objects, so results carry them. */
export type Result<T> = { ok: T } | { err: ErrorShape }

export async function guard<T>(run: () => T | Promise<T>): Promise<Result<T>> {
  try {
    return { ok: await run() }
  } catch (err) {
    return { err: shapeOf(err) }
  }
}

export function unwrap<T>(r: Result<T>): T {
  if ('err' in r) throw new AppError(r.err.status, r.err.code, r.err.message)
  return r.ok
}
