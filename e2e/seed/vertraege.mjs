import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  fixturePath,
  normalizeSeedName,
  seedViews,
} from '../support/seed-helpers.mjs'

// Invented contracts and letters for the contract tests (issue #7). Each view
// gets its own data, so the views can run at the same time.

/** One account per view; the login limit counts attempts per account. */
export const vertraegeAccounts = Object.fromEntries(
  seedViews.map((view) => [view, `Vertraege.${view}`]),
)

/** Names of the data that only one view sees and changes. */
export function viewContracts(view) {
  return {
    insurer: `Musterversicherung ${view}`,
    household: `Hausrat ${view}`,
    householdNumber: `HR-${view}-1`,
    utility: `Stadtwerke Vertragstest ${view}`,
    power: `Ökostrom ${view}`,
    bank: `Girokonto ${view}`,
    bankProvider: `Erfundene Bank ${view}`,
    policySummary: `Versicherungsschein Hausrat ${view}`,
    invoiceSummary: `Beitragsrechnung Hausrat ${view}`,
    detachSummary: `Falsch zugeordneter Brief ${view}`,
    created: `Haftpflicht neu ${view}`,
    createdProvider: `Neue Versicherung ${view}`,
  }
}

export function contractAssignmentLetter(view, kind, retry) {
  const suffix = `${view} ${kind} Lauf${retry + 1}`
  return {
    sender: `Zuordnungsversand ${suffix}`,
    summary: `Brief ohne Vertrag ${suffix}`,
  }
}

export function mergeContractNames(view, retry) {
  const suffix = `${view} Lauf${retry + 1}`
  return {
    target: `Hausrat Hauptvertrag ${suffix}`,
    duplicate: `Hausrat doppelt ${suffix}`,
    policySummary: `Versicherungsschein Hauptvertrag ${suffix}`,
    invoiceSummary: `Beitragsrechnung Hauptvertrag ${suffix}`,
    duplicateSummary: `Nachtrag Hausrat ${suffix}`,
  }
}

const passwordHash =
  '$argon2id$v=19$m=65536,t=3,p=4$rp7jNQUS8TYmUGzPhsAKqA$wLRvIBV4lsobDKp6/FK0hdrexdw2OV1wh0HRbPRf96w'

const fixture = fixturePath('erfundene-musterrechnung.pdf')

export const vertraege = {
  name: 'vertraege',
  run(sqlite, { archiveDir, attempts = 1 }) {
    const sender = (name) =>
      sqlite
        .prepare(
          'INSERT INTO sender (name, normalized_name) VALUES (?, ?) RETURNING id',
        )
        .pluck()
        .get(name, normalizeSeedName(name))
    let counter = 0
    const letter = ({
      senderId,
      letterDate,
      docType,
      summary,
      caseId = null,
    }) => {
      counter += 1
      const sha256 = createHash('sha256')
        .update(`vertraege-${counter}`)
        .digest('hex')
      const directory = join(archiveDir, '2026', '02', sha256)
      mkdirSync(directory, { recursive: true })
      copyFileSync(fixture, join(directory, 'original.pdf'))
      return sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name,
             original_path, letter_date, received_at, doc_type, sender_id,
             summary, case_id, ocr_status, analysis_status)
           VALUES (?, 'scan', ?, ?, ?, '2026-11-20 08:00:00', ?, ?, ?, ?,
             'complete', 'complete')
           RETURNING id`,
        )
        .pluck()
        .get(
          sha256,
          `erfundener-vertragsbrief-${counter}.pdf`,
          `2026/02/${sha256}/original.pdf`,
          letterDate,
          docType,
          senderId,
          summary,
          caseId,
        )
    }
    const contract = (values) => {
      const row = {
        kind: 'vertrag',
        title: null,
        contract_number: null,
        premium_cents: null,
        premium_interval: null,
        end_date: null,
        notice_period: null,
        uncertain_fields: '[]',
        ...values,
      }
      const names = Object.keys(row)
      return sqlite
        .prepare(
          `INSERT INTO contract (${names.join(', ')})
           VALUES (${names.map((name) => `@${name}`).join(', ')}) RETURNING id`,
        )
        .pluck()
        .get(row)
    }
    const link = sqlite.prepare(
      'INSERT INTO contract_document (contract_id, document_id) VALUES (?, ?)',
    )

    sqlite.transaction(() => {
      const insertAccount = sqlite.prepare(
        'INSERT INTO user_account (username, display_name, password_hash) VALUES (?, ?, ?)',
      )
      for (const name of Object.values(vertraegeAccounts))
        insertAccount.run(name.toLowerCase(), name, passwordHash)

      for (const view of seedViews) {
        const names = viewContracts(view)
        const insurer = sender(names.insurer)
        const household = contract({
          kind: 'versicherung',
          category: 'versicherung',
          provider_id: insurer,
          title: names.household,
          contract_number: names.householdNumber,
          premium_cents: 990,
          premium_interval: 'monatlich',
          end_date: '2030-12-31',
          notice_period: '3 Monate zum Ablauf',
          uncertain_fields: '["end_date"]',
        })
        const policy = letter({
          senderId: insurer,
          letterDate: '2026-01-15',
          docType: 'vertrag',
          summary: names.policySummary,
        })
        const claim = sqlite
          .prepare(
            'INSERT INTO "case" (title, sender_id) VALUES (?, ?) RETURNING id',
          )
          .pluck()
          .get(`Beitrag Hausrat ${view}`, insurer)
        const invoice = letter({
          senderId: insurer,
          letterDate: '2026-10-01',
          docType: 'rechnung',
          summary: names.invoiceSummary,
          caseId: claim,
        })
        sqlite
          .prepare(
            `INSERT INTO payment (case_id, document_id, amount_cents, recipient,
               due_date)
             VALUES (?, ?, 11880, ?, '2026-12-01')`,
          )
          .run(claim, invoice, names.insurer)
        const wrong = letter({
          senderId: insurer,
          letterDate: '2026-03-01',
          docType: 'info',
          summary: names.detachSummary,
        })
        for (const documentId of [policy, invoice, wrong])
          link.run(household, documentId)

        for (let retry = 0; retry < attempts; retry += 1) {
          const merge = mergeContractNames(view, retry)
          const mergeTarget = contract({
            kind: 'versicherung',
            category: 'versicherung',
            provider_id: insurer,
            title: merge.target,
          })
          for (const [letterDate, summary] of [
            ['2026-01-15', merge.policySummary],
            ['2026-02-01', merge.invoiceSummary],
          ])
            link.run(
              mergeTarget,
              letter({
                senderId: insurer,
                letterDate,
                docType: 'info',
                summary,
              }),
            )

          const duplicate = contract({
            kind: 'versicherung',
            category: 'versicherung',
            provider_id: insurer,
            title: merge.duplicate,
          })
          link.run(
            duplicate,
            letter({
              senderId: insurer,
              letterDate: '2026-05-01',
              docType: 'vertrag',
              summary: merge.duplicateSummary,
            }),
          )
        }

        const utility = sender(names.utility)
        link.run(
          contract({
            category: 'energie',
            provider_id: utility,
            title: names.power,
            premium_cents: 6500,
            premium_interval: 'monatlich',
          }),
          letter({
            senderId: utility,
            letterDate: '2026-02-01',
            docType: 'vertrag',
            summary: `Stromvertrag ${view}`,
          }),
        )
        contract({
          category: 'bank',
          provider_id: sender(names.bankProvider),
          title: names.bank,
          contract_number: `DE-${view}-0815`,
        })

        for (const kind of ['Bank', 'Strom']) {
          for (let retry = 0; retry < attempts; retry += 1) {
            const free = contractAssignmentLetter(view, kind, retry)
            letter({
              senderId: sender(free.sender),
              letterDate: '2026-04-01',
              docType: 'vertrag',
              summary: free.summary,
            })
          }
        }
      }
    })()
  },
}
