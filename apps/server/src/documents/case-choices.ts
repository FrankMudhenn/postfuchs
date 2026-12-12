import type {
  CaseChoice,
  CaseChoicesResponse,
  LetterState,
} from '@postfuchs/shared'
import { effectiveLetterDateSql } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument, caseTitleSql, shownCase } from './active.js'
import { letterStates } from './letter-state.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']
type SenderColumns = { senderId: number | null; senderName: string | null }
type CaseRow = Pick<CaseChoice, 'id' | 'title' | 'status'> & SenderColumns
type CaseLetter = NonNullable<CaseChoice['lastLetter']> &
  SenderColumns & { caseId: number; sortDate: string | null }

const statePriority = { payment_open: 4, task_open: 3, replaced: 2, done: 1 }

function mergeState(current: LetterState, next: LetterState): LetterState {
  if (!current) return next
  if (!next) return current
  if (current.kind !== next.kind) {
    return statePriority[next.kind] > statePriority[current.kind]
      ? next
      : current
  }
  if ('deferredUntil' in current && 'deferredUntil' in next) {
    return (next.deferredUntil ?? '') < (current.deferredUntil ?? '')
      ? next
      : current
  }
  if (current.kind === 'replaced' && next.kind === 'replaced') {
    return { kind: 'replaced', caseOpen: current.caseOpen || next.caseOpen }
  }
  if (current.kind === 'done' && next.kind === 'done') {
    return (next.doneOn ?? '') > (current.doneOn ?? '') ? next : current
  }
  return current
}

export function caseChoices(
  sqlite: Sqlite,
  today: string,
): CaseChoicesResponse {
  const cases = sqlite
    .prepare<[], CaseRow>(
      `SELECT c.id, ${caseTitleSql('c')} AS title, c.status,
       s.id AS senderId, s.name AS senderName
     FROM "case" c LEFT JOIN sender s ON s.id = c.sender_id
     WHERE ${shownCase('c')}`,
    )
    .all()
  const sortDateSql = effectiveLetterDateSql()
  const letters = sqlite
    .prepare<[], CaseLetter>(
      `SELECT d.id, d.case_id AS caseId, d.letter_date AS letterDate,
       d.received_at AS receivedAt, d.doc_type AS docType,
       s.id AS senderId, s.name AS senderName, ${sortDateSql} AS sortDate
     FROM ${activeDocument} d LEFT JOIN sender s ON s.id = d.sender_id
     WHERE d.case_id IS NOT NULL
     ORDER BY ${sortDateSql} DESC, d.id DESC`,
    )
    .all()
  const states = letterStates(
    sqlite,
    letters.map(({ id }) => id),
    today,
  )
  const byCase = new Map<
    number,
    { latest: CaseLetter; state: LetterState; count: number }
  >()
  for (const letter of letters) {
    const state = states.get(letter.id)?.letterState ?? null
    const entry = byCase.get(letter.caseId)
    if (entry) {
      entry.state = mergeState(entry.state, state)
      entry.count += 1
    } else {
      byCase.set(letter.caseId, { latest: letter, state, count: 1 })
    }
  }

  cases.sort(
    (first, second) =>
      Number(first.status === 'erledigt') -
        Number(second.status === 'erledigt') ||
      (byCase.get(second.id)?.latest.sortDate ?? '').localeCompare(
        byCase.get(first.id)?.latest.sortDate ?? '',
      ) ||
      second.id - first.id,
  )
  return {
    cases: cases.map(({ id, title, status, ...caseSender }) => {
      const entry = byCase.get(id)
      const latest = entry?.latest
      const { senderId, senderName } =
        caseSender.senderId === null && latest ? latest : caseSender
      return {
        id,
        title,
        status,
        sender:
          senderId === null ? null : { id: senderId, name: senderName ?? '' },
        lastLetter: latest
          ? {
              id: latest.id,
              letterDate: latest.letterDate,
              receivedAt: latest.receivedAt,
              docType: latest.docType,
            }
          : null,
        state: entry?.state ?? null,
        documentCount: entry?.count ?? 0,
      }
    }),
  }
}
