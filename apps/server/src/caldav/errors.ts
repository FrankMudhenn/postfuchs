import type { CalendarErrorCode } from '@postfuchs/shared'

/**
 * A calendar error with a fixed code. The message is the code only: no
 * address, user name, password or server answer ever ends up in a message
 * or a log line.
 */
export class CalDavError extends Error {
  constructor(
    readonly code: CalendarErrorCode,
    options?: { cause?: unknown },
  ) {
    super(code, options)
    this.name = 'CalDavError'
  }
}

/** Errors after which nothing more is sent until the user acts. */
export function stopsSync(code: CalendarErrorCode) {
  return (
    code === 'auth-rejected' ||
    code === 'password-unreadable' ||
    code === 'calendar-missing' ||
    code === 'address-invalid' ||
    code === 'address-not-allowed' ||
    code === 'redirect-elsewhere' ||
    code === 'certificate'
  )
}

/** Errors of one entry only; the others go on. */
export function concernsEntry(code: CalendarErrorCode) {
  return code === 'entry-rejected' || code === 'foreign-entry'
}
