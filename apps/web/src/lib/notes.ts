import {
  followUpCompleteSchema,
  historyResponseSchema,
  noteUpdateSchema,
  type FollowUpChoice,
  type FollowUpComplete,
  type NoteCreate,
  type NoteUpdate,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { apiFetch, parseResponse } from '@/lib/api'
import { documentsKey, historyKey } from '@/lib/documents'
import { paymentsKey } from '@/lib/payments'
import { formatServerTime, instantOf, wallClockOf } from '@/lib/calendar'

export { historyKey }

/** Whose history: a letter's, a case's or a payment's. */
export type HistoryScope =
  { documentId: number } | { caseId: number } | { paymentId: number }

function historyPath(scope: HistoryScope) {
  if ('documentId' in scope) return `/api/documents/${scope.documentId}/history`
  if ('caseId' in scope) return `/api/cases/${scope.caseId}/history`
  return `/api/payments/${scope.paymentId}/history`
}

export function historyQuery(client: QueryClient, scope: HistoryScope) {
  return queryOptions({
    queryKey: [...historyKey, scope],
    queryFn: async ({ signal }) =>
      parseResponse(
        historyResponseSchema,
        await apiFetch(client, historyPath(scope), { signal }),
      ),
  })
}

function refresh(client: QueryClient) {
  void client.invalidateQueries({ queryKey: historyKey })
  // Follow-ups stand under "Zu erledigen"; the search finds notes.
  void client.invalidateQueries({ queryKey: paymentsKey })
  void client.invalidateQueries({ queryKey: documentsKey })
}

async function send(
  client: QueryClient,
  path: string,
  init: { method: 'POST' | 'PUT' | 'DELETE'; body?: unknown },
) {
  try {
    return await apiFetch(client, path, init)
  } finally {
    // Also after a refusal: another tab may have done or deleted it.
    refresh(client)
  }
}

export const noteActions = {
  create: (client: QueryClient, note: NoteCreate) =>
    send(client, '/api/notes', { method: 'POST', body: note }),
  update: (client: QueryClient, id: number, note: NoteUpdate) =>
    send(client, `/api/notes/${id}`, {
      method: 'PUT',
      body: noteUpdateSchema.parse(note),
    }),
  remove: (client: QueryClient, id: number) =>
    send(client, `/api/notes/${id}`, { method: 'DELETE' }),
  setFollowUp: (client: QueryClient, id: number, choice: FollowUpChoice) =>
    send(client, `/api/notes/${id}/follow-up`, { method: 'PUT', body: choice }),
  completeFollowUp: (client: QueryClient, id: number, body: FollowUpComplete) =>
    send(client, `/api/notes/${id}/follow-up/done`, {
      method: 'POST',
      body: followUpCompleteSchema.parse(body),
    }),
}

/**
 * A moment (UTC, ISO) on the server's clock, e.g. "22.11.2026, 12:05".
 */
export function formatMoment(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return formatServerTime(date, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * A moment (UTC, ISO) as the value of a note's date and time fields
 * (YYYY-MM-DDTHH:MM), on the server's clock.
 */
export function toLocalInput(value: string | Date) {
  const clock = wallClockOf(typeof value === 'string' ? new Date(value) : value)
  return `${clock.date}T${clock.time}`
}

/** YYYY-MM-DDTHH:MM on the server's clock as a moment (UTC, ISO), or null. */
export function fromLocalInput(value: string) {
  const [date = '', time = ''] = value.split('T')
  return instantOf(date, time)
}
