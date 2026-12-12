import type { LetterState, PaymentStatus } from '@postfuchs/shared'
import { dayOfStored, localDaySql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { paymentDeferrals } from '../payments/deferrals.js'
import { openTasksByLetter } from '../tasks/board.js'
import { activeDocument, visiblePayment } from './active.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

type LetterPayment = {
  id: number
  documentId: number
  caseId: number
  dueDate: string | null
  status: PaymentStatus
  paidAt: string | null
  settledAt: string | null
}

type LetterReadState = {
  letterState: LetterState
  openPaymentId: number | null
  openTaskId: number | null
  openTaskDocumentId: number | null
}

/** Read the display state and the existing filing links for active letters in bulk. */
export function letterStates(
  sqlite: Sqlite,
  ids: number[],
  today: string,
  matchingTasks?: ReturnType<typeof openTasksByLetter>,
) {
  const result = new Map<number, LetterReadState>()
  if (ids.length === 0) return result
  const idsJson = JSON.stringify(ids)
  const letters = sqlite
    .prepare<[string], { id: number; caseId: number | null }>(
      `SELECT id, case_id AS caseId FROM ${activeDocument}
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(idsJson)
  const openTasks = matchingTasks ?? openTasksByLetter(sqlite, today, letters)
  const payments = sqlite
    .prepare<[string], LetterPayment>(
      `SELECT p.id, p.document_id AS documentId, p.case_id AS caseId,
         p.due_date AS dueDate, p.status, p.paid_at AS paidAt,
         p.settled_at AS settledAt
       FROM ${visiblePayment} p JOIN ${activeDocument} d ON d.id = p.document_id
       WHERE d.id IN (SELECT value FROM json_each(?)) AND p.status <> 'altbestand'
       ORDER BY p.id`,
    )
    .all(idsJson)
  const replacedCases = new Set(
    payments
      .filter(({ status }) => status === 'ersetzt')
      .map(({ caseId }) => caseId),
  )
  const openCases = new Set(
    replacedCases.size === 0
      ? []
      : sqlite
          .prepare<[string], number>(
            `SELECT DISTINCT case_id FROM ${visiblePayment} p
             WHERE p.status = 'offen' AND p.case_id IN (SELECT value FROM json_each(?))`,
          )
          .pluck()
          .all(JSON.stringify([...replacedCases])),
  )
  const byLetter = new Map<number, LetterPayment[]>()
  for (const payment of payments) {
    const own = byLetter.get(payment.documentId)
    if (own) own.push(payment)
    else byLetter.set(payment.documentId, [payment])
  }
  const deferrals = paymentDeferrals(
    sqlite,
    payments.filter(({ status }) => status === 'offen'),
    today,
  )
  const doneTasks = new Map(
    sqlite
      .prepare<[string], { documentId: number; doneOn: string | null }>(
        `SELECT document_id AS documentId, max(${localDaySql}(done_at)) AS doneOn
         FROM task WHERE document_id IN (SELECT value FROM json_each(?))
           AND deleted_at IS NULL AND status IN ('erledigt', 'nicht_noetig')
         GROUP BY document_id`,
      )
      .all(idsJson)
      .map(({ documentId, doneOn }) => [documentId, doneOn]),
  )
  for (const { id } of letters) {
    const own = byLetter.get(id) ?? []
    const openPayments = own
      .filter(({ status }) => status === 'offen')
      .map(({ id: paymentId }) => {
        const deferral = deferrals.get(paymentId)
        return {
          paymentId,
          deferredUntil:
            deferral?.state === 'zurueckgestellt' ? deferral.returnsOn : null,
        }
      })
    const openPaymentId = openPayments[0]?.paymentId ?? null
    // An actionable payment comes first; otherwise use the first return day.
    const payment = openPayments.sort((first, second) =>
      (first.deferredUntil ?? '').localeCompare(second.deferredUntil ?? ''),
    )[0]
    const task = openTasks.get(id)
    let letterState: LetterState
    if (payment) {
      letterState = { kind: 'payment_open', ...payment }
    } else if (task) {
      letterState = {
        kind: 'task_open',
        taskId: task.id,
        taskDocumentId: task.documentId,
        deferredUntil: task.deferredUntil,
      }
    } else {
      letterState = closedState(own, openCases, doneTasks.get(id))
    }
    result.set(id, {
      letterState,
      openPaymentId,
      openTaskId: task?.id ?? null,
      openTaskDocumentId: task?.documentId ?? null,
    })
  }
  return result
}

function closedState(
  payments: LetterPayment[],
  openCases: Set<number>,
  taskDoneOn: string | null | undefined,
): LetterState {
  const replaced = payments.filter(({ status }) => status === 'ersetzt')
  if (replaced.length > 0)
    return {
      kind: 'replaced',
      caseOpen: replaced.some(({ caseId }) => openCases.has(caseId)),
    }
  const settled = payments.filter(
    ({ status }) => status === 'bezahlt' || status === 'nicht_zu_bezahlen',
  )
  if (settled.length === 0 && taskDoneOn === undefined) return null

  const dates = settled
    // As everywhere else: the day it was paid, otherwise the day it was
    // ticked off (settledOnSql).
    .map(({ paidAt, settledAt }) => {
      const day = paidAt ?? settledAt
      return day === null ? null : dayOfStored(day)
    })
    .concat(taskDoneOn ?? null)
    .filter((date) => date !== null)
  return { kind: 'done', doneOn: dates.sort().at(-1) ?? null }
}
