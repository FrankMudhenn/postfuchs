import {
  calendarStatusSchema,
  type CalendarErrorCode,
  type CalendarStatus,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from '@/lib/api'

export const calendarKey = ['calendar'] as const

export function calendarOptions(client: QueryClient) {
  return queryOptions({
    queryKey: calendarKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        calendarStatusSchema,
        await apiFetch(client, '/api/calendar', { signal }),
      ),
    retry: false,
  })
}

export function hasCalendarWarning(status: CalendarStatus | undefined) {
  return status?.state === 'stopped'
}

const calendarErrorKeys = {
  'address-invalid': 'addressInvalid',
  'address-not-allowed': 'addressNotAllowed',
  unreachable: 'unreachable',
  certificate: 'certificate',
  'auth-rejected': 'authRejected',
  'redirect-elsewhere': 'redirectElsewhere',
  'no-calendars': 'noCalendars',
  'calendar-missing': 'calendarMissing',
  'bad-response': 'badResponse',
  'entry-rejected': 'entryRejected',
  'foreign-entry': 'foreignEntry',
  'password-unreadable': 'passwordUnreadable',
} as const satisfies Record<CalendarErrorCode, string>

export function calendarErrorText(code: CalendarErrorCode) {
  return i18n.t(`calendar:errors.${calendarErrorKeys[code]}`)
}
