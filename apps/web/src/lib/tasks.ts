import i18n from 'i18next'
import {
  deferResponseSchema,
  taskDeferSchema,
  taskUndeferSchema,
  type DeferResponse,
  type TaskCreate,
  type TaskDefer,
  type TaskKind,
  type TaskState,
  type HistoryEntryKind,
  type TaskItem,
  type TaskStatus,
  type TaskStatusUpdate,
  type TaskUndefer,
  type TaskUpdate,
} from '@postfuchs/shared'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { ApiError, apiFetch, isSeenConflict, parseResponse } from '@/lib/api'
import { documentsKey, formatDate, historyKey } from '@/lib/documents'
import { paymentsKey } from '@/lib/payments'

async function send(
  client: QueryClient,
  path: string,
  init: { method: 'POST' | 'PUT' | 'DELETE'; body?: unknown },
) {
  await apiFetch(client, path, init)
  // The lock ends with the answer; the lists reload in the background. In an
  // object, so that awaiting `send` does not wait for the reload (a dialog
  // uses it to keep a new edit from starting with the old values).
  return { refreshed: refreshTasks(client) }
}

async function refreshTasks(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: paymentsKey }),
    client.invalidateQueries({ queryKey: documentsKey }),
    client.invalidateQueries({ queryKey: historyKey }),
    client.invalidateQueries({ queryKey: ['senders'] }),
  ])
}

async function sendUpdate(
  client: QueryClient,
  path: string,
  body: TaskUpdate | TaskStatusUpdate,
) {
  try {
    return await send(client, path, { method: 'PUT', body })
  } catch (error) {
    if (error instanceof ApiError && error.status === 409)
      void refreshTasks(client)
    throw error
  }
}

export const taskActions = {
  create: (client: QueryClient, body: TaskCreate) =>
    send(client, '/api/tasks', { method: 'POST', body }),
  update: (client: QueryClient, id: number, body: TaskUpdate) =>
    sendUpdate(client, `/api/tasks/${id}`, body),
  setStatus: (
    client: QueryClient,
    { id, version }: Pick<TaskItem, 'id' | 'version'>,
    status: TaskStatus,
  ) =>
    sendUpdate(client, `/api/tasks/${id}/status`, {
      status,
      seen: { version },
    }),
  remove: (client: QueryClient, id: number) =>
    send(client, `/api/tasks/${id}`, { method: 'DELETE' }),
  defer: async (client: QueryClient, body: TaskDefer) => {
    try {
      const result = parseResponse(
        deferResponseSchema,
        await apiFetch(client, '/api/tasks/defer', {
          method: 'POST',
          body: taskDeferSchema.parse(body),
        }),
      )
      void refreshTasks(client)
      return result
    } catch (error) {
      if (isSeenConflict(error)) void refreshTasks(client)
      throw error
    }
  },
  undefer: (client: QueryClient, body: TaskUndefer) =>
    send(client, '/api/tasks/undefer', {
      method: 'POST',
      body: taskUndeferSchema.parse(body),
    }),
}

export const taskKindKeys = {
  termin: 'kind.appointment',
  frist: 'kind.deadline',
  einreichen: 'kind.submit',
  entscheiden: 'kind.decide',
  sonstiges: 'kind.other',
  wiedervorlage: 'kind.followUp',
} as const satisfies Record<TaskKind, string>

/** Name of a task kind in the active language, for use outside of React. */
export function taskKindLabel(kind: TaskKind): string {
  return i18n.t(`tasks:${taskKindKeys[kind]}`)
}

export const taskStateKeys = {
  offen: 'state.open',
  erledigt: 'state.done',
  nicht_noetig: 'state.notNeeded',
  altbestand: 'state.oldLetters',
} as const satisfies Record<TaskState, string>

export const taskChangeKeys = {
  offen: 'tasks:changed.reopened',
  erledigt: 'tasks:changed.done',
  nicht_noetig: 'tasks:changed.notNeeded',
  delete: 'tasks:changed.deleted',
} as const satisfies Record<TaskStatus | 'delete', string>

export const noteKindKeys = {
  notiz: 'noteKind.note',
  telefonat: 'noteKind.phoneCall',
  email: 'noteKind.email',
  brief: 'noteKind.letterWritten',
  wiedervorlage: 'noteKind.followUp',
  aufgabe: 'noteKind.task',
  zahlung: 'noteKind.payment',
  verarbeitung: 'noteKind.processing',
} as const satisfies Record<HistoryEntryKind, string>

export function taskCountLabel(count: number) {
  return i18n.t('tasks:count.tasks', { count })
}

export function taskDaysLabel(count: number) {
  return i18n.t('tasks:count.days', { count })
}

export function taskDeferredText(
  task: TaskItem,
  { backBeforeDeadline }: DeferResponse,
  until: string,
  days: number | undefined,
) {
  const date = formatDate(until)
  if (!backBeforeDeadline.includes(task.id))
    return i18n.t('tasks:defer.saved', { date })
  const interval = days === undefined ? '' : ` ${taskDaysLabel(days)}`
  return i18n.t(
    task.kind === 'termin'
      ? 'tasks:defer.savedBeforeAppointment'
      : 'tasks:defer.savedBeforeDeadline',
    { date, interval },
  )
}

export function taskDeferralReturnDate(
  deferral: { returnsOn: string; until: string },
  days?: number,
  appointment = false,
) {
  const date = formatDate(deferral.returnsOn)
  if (deferral.returnsOn >= deferral.until) return date
  const chosen = formatDate(deferral.until)
  if (days === undefined)
    return i18n.t('tasks:defer.returnEarly', { date, chosen })
  return i18n.t(
    appointment
      ? 'tasks:defer.returnBeforeAppointment'
      : 'tasks:defer.returnBeforeDeadline',
    { date, chosen, days: taskDaysLabel(days) },
  )
}

// A dated open task can be exported even while deferred. Done, unneeded, and
// legacy tasks are excluded.
export function canExportToCalendar(task: Pick<TaskItem, 'dueOn' | 'state'>) {
  return task.dueOn !== null && task.state === 'offen'
}

export function taskAnchor(id: number) {
  return `aufgabe-${id}`
}

export function letterTaskPath(documentId: number, taskId: number) {
  return `/ablage/${documentId}#${taskAnchor(taskId)}`
}

/** The target may first appear after the query resolves. */
export function useTaskAnchor(
  tasks: readonly { id: number }[],
  { section = false, focus = false }: { section?: boolean; focus?: boolean },
) {
  const { hash, key } = useLocation()
  const target = hash.slice(1)
  const shown =
    (section && target === 'aufgaben') ||
    tasks.some(({ id }) => target === taskAnchor(id))

  useEffect(() => {
    if (!shown) return
    const row = document.getElementById(target)
    row?.scrollIntoView?.({ block: 'center' })
    if (focus) row?.focus({ preventScroll: true })
  }, [focus, key, shown, target])
}
