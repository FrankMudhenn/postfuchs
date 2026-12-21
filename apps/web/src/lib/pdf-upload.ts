import { maxUploadBytes, type Intake } from '@postfuchs/shared'
import type { QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { ApiError, errorMessage } from './api'
import { AccountChangedError, uploadPdf } from './documents'
import { sendWhenOnline } from './offline-write'

/**
 * Why a chosen set of PDFs is not sent at all, or null. Checked before
 * sending: a rejected large upload often ends as a broken connection, and the
 * server's message would not arrive.
 */
export function pdfSelectionProblem(files: readonly File[]) {
  if (files.some((file) => file.size > maxUploadBytes))
    return i18n.t('inbox:pdf.sizeLimit')
  if (
    files.some(
      (file) =>
        file.type !== 'application/pdf' &&
        !file.name.toLowerCase().endsWith('.pdf'),
    )
  )
    return i18n.t('inbox:pdf.onlyPdf')
  return null
}

/**
 * Uploads PDFs one by one, each as its own letter, with the target and
 * account chosen for the whole batch. If the connection is offline, the
 * remaining files are left unsent. Used by the filing page and the page for
 * shared files, so both take exactly the same way to the server.
 */
export async function sendPdfBatch(
  client: QueryClient,
  {
    files,
    intake,
    accountId,
  }: { files: readonly File[]; intake: Intake; accountId: number | null },
) {
  const sent: File[] = []
  const failed: string[] = []
  let offlineProblem = ''
  for (const [index, file] of files.entries()) {
    try {
      await sendWhenOnline(() => uploadPdf(client, file, intake, accountId))
      sent.push(file)
    } catch (error) {
      // Only a check before sending proves that nothing went out.
      if (error instanceof ApiError && error.status === 0) {
        const unsent = files.slice(index).map(({ name }) => name)
        offlineProblem = i18n.t('inbox:pdf.uploadOffline', {
          count: unsent.length,
          files: unsent.join(', '),
        })
        break
      }
      failed.push(`${file.name}: ${errorMessage(error)}`)
      if (error instanceof AccountChangedError) break
    }
  }
  const problem = [
    failed.length > 0
      ? i18n.t('inbox:pdf.uploadFailed', { files: failed.join('; ') })
      : '',
    offlineProblem,
  ]
    .filter(Boolean)
    .join(' ')
  return { uploaded: sent.length, sent, problem }
}
