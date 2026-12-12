import { sql } from 'drizzle-orm'
import { documents } from '../db/schema.js'

/** Restores an unsent attempt or sets aside a possibly delivered one. */
export function interruptedAnalysis() {
  // Before the upgrade only the last shipment timestamp was available.
  const sent = sql`(${documents.analysisDispatch} IS 'sending' OR
    (${documents.analysisDispatch} IS NULL AND ${documents.analysisSentAt} IS NOT NULL))`
  return {
    analysisStatus: sql`case
      when ${sent} or ${documents.analysisDispatch} = 'preparing_retry' then 'error'
      else 'pending'
    end`,
    analysisDispatch: null,
    analysisErrorCode: sql`case when ${sent}
      then 'request_interrupted' else ${documents.analysisErrorCode} end`,
    analysisNextAttemptAt: sql`case when not ${sent} then ${documents.analysisNextAttemptAt} end`,
    analysisReleasedAt: sql`case when not ${sent} then ${documents.analysisReleasedAt} end`,
  }
}
