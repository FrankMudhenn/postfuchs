// A collective payment in the history of its letters (#93, history #87):
// one entry per letter when it is paid by a transfer, when the transfer is
// undone, and when its payment is taken out again. A payment without a
// letter has no history to write to.
import { addHistoryEntry } from '../notes/queries.js'
import type { HistoryEvent } from '@postfuchs/shared'
import type { openDatabase } from '../database.js'
import { formatCents, formatDay } from './history-format.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']
type TransferHistory = { text: string; event: HistoryEvent }

function reopening(status: string) {
  if (status === 'offen') return 'open'
  if (status === 'ersetzt') return 'replaced'
  return 'backlog'
}

function afterReopening(
  reopenedAs: ReturnType<typeof reopening>,
  subject: string,
) {
  if (reopenedAs === 'open') return `${subject} ist wieder offen.`
  if (reopenedAs === 'replaced')
    return `${subject} ist ersetzt, weil ein neuerer Brief im Vorgang steht.`
  return `${subject} zählt weiterhin zum Altbestand.`
}

/** The stored sentence and event for each entry. */
export const transferHistoryText = {
  /** E.g. "Sammelzahlung: Überweisung 12 über 700,00 € am 20.11.2026." */
  paid(transfer: {
    id: number
    amountCents: number
    currency: string
    paidAt: string | null
    note: string | null
  }): TransferHistory {
    const day =
      transfer.paidAt === null
        ? 'ohne Datum'
        : `am ${formatDay(transfer.paidAt)}`
    const text = `Sammelzahlung: Überweisung ${transfer.id} über ${formatCents(transfer.amountCents, transfer.currency)} ${day}.`
    const { id: transferId, amountCents, currency, paidAt, note } = transfer
    return {
      text: note === null ? text : `${text} Notiz: ${note}`,
      event: {
        event: 'transfer-paid',
        params: { transferId, amountCents, currency, paidAt, note },
      },
    }
  },
  undone(transferId: number, status: string): TransferHistory {
    const reopenedAs = reopening(status)
    return {
      text: `Sammelzahlung rückgängig gemacht: Überweisung ${transferId} entfernt, ${afterReopening(reopenedAs, 'die Zahlung')}`,
      event: { event: 'transfer-undone', params: { transferId, reopenedAs } },
    }
  },
  removed(transferId: number, status: string): TransferHistory {
    const reopenedAs = reopening(status)
    return {
      text: `Zahlung aus Überweisung ${transferId} genommen, ${afterReopening(reopenedAs, 'sie')}`,
      event: {
        event: 'transfer-payment-removed',
        params: { transferId, reopenedAs },
      },
    }
  },
}

/** Writes one entry to each of these letters, inside the caller's transaction. */
export function recordTransferInHistory(
  sqlite: Sqlite,
  history: TransferHistory,
  documentIds: readonly (number | null)[],
  accountId: number,
  now: Date,
) {
  for (const documentId of new Set(documentIds))
    if (documentId !== null)
      addHistoryEntry(sqlite, {
        documentId,
        kind: 'notiz',
        ...history,
        accountId,
        now,
      })
}
