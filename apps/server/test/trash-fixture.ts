// A signed-in app with invented letters for the trash tests (#81). Every
// name, number and file here is made up.
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiClient } from './api-client.js'
import { startTestApp } from './app-fixture.js'

const credentials = {
  username: 'erika.papierkorb',
  password: 'synthetic-account-password-81',
}

export type LetterSeed = {
  sender?: string | null
  senderOrigin?: 'ai' | 'user'
  summary?: string | null
  ocrText?: string
  letterDate?: string | null
  invoiceNumber?: string | null
  caseId?: number | null
  tags?: { name: string; origin: 'ai' | 'user' }[]
  userFields?: string[]
  source?: 'scan' | 'privat'
  /** Without files, only the row (e.g. for queries alone). */
  files?: boolean
  receivedAt?: string
  ocrStatus?: string
  analysisStatus?: string
}

export type PaymentSeed = {
  caseId: number
  documentId: number
  amountCents?: number
  status?: string
  paidAt?: string | null
  settledAt?: string | null
  referenceText?: string | null
  recipient?: string
  iban?: string | null
}

/** The clock of these tests: Sunday 2026-11-22, 11:00 UTC. */
export const testNow = new Date('2026-11-22T11:00:00.000Z')

export async function startTrashApp(options: { now?: () => Date } = {}) {
  let clock = options.now ?? (() => testNow)
  const { app, config, sqlite } = await startTestApp(() => clock())
  const { send, signUp } = apiClient(app)
  await signUp(credentials.username, credentials.password, {
    setupOnly: true,
  })

  function senderId(name: string, origin: 'ai' | 'user' = 'ai') {
    const normalized = name.toLowerCase()
    const existing = sqlite
      .prepare('SELECT id FROM sender WHERE normalized_name = ?')
      .pluck()
      .get(normalized) as number | undefined
    return (
      existing ??
      Number(
        sqlite
          .prepare(
            'INSERT INTO sender (name, normalized_name, origin) VALUES (?, ?, ?)',
          )
          .run(name, normalized, origin).lastInsertRowid,
      )
    )
  }

  function tagId(name: string, origin: 'ai' | 'user') {
    const existing = sqlite
      .prepare('SELECT id FROM tag WHERE name = ?')
      .pluck()
      .get(name) as number | undefined
    return (
      existing ??
      Number(
        sqlite
          .prepare('INSERT INTO tag (name, origin) VALUES (?, ?)')
          .run(name, origin).lastInsertRowid,
      )
    )
  }

  let counter = 0
  /** A letter with its archive folder: original, searchable PDF, one page. */
  function letter(seed: LetterSeed = {}) {
    counter += 1
    const content = Buffer.from(
      `%PDF-1.4\n% erfundener Brief ${counter} #81\n%%EOF\n`,
    )
    const sha256 = createHash('sha256').update(content).digest('hex')
    const folder = `2026/11/${sha256}`
    const sender =
      seed.sender === null
        ? null
        : senderId(seed.sender ?? 'Quokka Versand GmbH', seed.senderOrigin)
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
             ocr_path, page_count, received_at, letter_date, doc_type, sender_id,
             case_id, summary, invoice_number, ocr_text, ocr_status,
             analysis_status, user_fields)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'rechnung', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sha256,
          seed.source ?? 'scan',
          `scan-${counter}.pdf`,
          `${folder}/original.pdf`,
          `${folder}/durchsuchbar.pdf`,
          seed.receivedAt ?? '2026-11-02 09:00:00',
          seed.letterDate === undefined ? '2026-11-01' : seed.letterDate,
          sender,
          seed.caseId ?? null,
          seed.summary === undefined
            ? `Erfundener Brief ${counter}`
            : seed.summary,
          seed.invoiceNumber ?? null,
          seed.ocrText ?? `Erfundener Text ${counter}`,
          seed.ocrStatus ?? 'complete',
          seed.source === 'privat'
            ? 'skipped'
            : (seed.analysisStatus ?? 'complete'),
          JSON.stringify(seed.userFields ?? []),
        ).lastInsertRowid,
    )
    for (const tag of seed.tags ?? [])
      sqlite
        .prepare(
          'INSERT INTO document_tag (document_id, tag_id, origin) VALUES (?, ?, ?)',
        )
        .run(id, tagId(tag.name, tag.origin), tag.origin)
    if (seed.files !== false) {
      const directory = join(config.archiveDir, folder)
      mkdirSync(join(directory, 'seiten'), { recursive: true, mode: 0o700 })
      writeFileSync(join(directory, 'original.pdf'), content)
      chmodSync(join(directory, 'original.pdf'), 0o400)
      writeFileSync(join(directory, 'durchsuchbar.pdf'), content)
      writeFileSync(
        join(directory, 'seiten', 'seite-001.jpg'),
        'erfundenes Bild',
      )
    }
    return { id, sha256, folder, directory: join(config.archiveDir, folder) }
  }

  function newCase(
    title: string,
    sender: string | null,
    origin: 'ai' | 'user' = 'ai',
  ) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO "case" (title, sender_id, origin) VALUES (?, ?, ?)`,
        )
        .run(title, sender === null ? null : senderId(sender), origin)
        .lastInsertRowid,
    )
  }

  function payment(seed: PaymentSeed) {
    return Number(
      sqlite
        .prepare(
          `INSERT INTO payment (case_id, document_id, amount_cents, recipient,
             reference_text, due_date, status, paid_at, settled_at, iban)
           VALUES (?, ?, ?, ?, ?, '2026-12-15', ?, ?, ?, ?)`,
        )
        .run(
          seed.caseId,
          seed.documentId,
          seed.amountCents ?? 12345,
          seed.recipient ?? 'Quokka Versand GmbH',
          seed.referenceText ?? null,
          seed.status ?? 'offen',
          seed.paidAt ?? null,
          seed.settledAt ?? null,
          seed.iban ?? null,
        ).lastInsertRowid,
    )
  }

  function contract(
    title: string,
    provider: string,
    documentIds: number[],
    origin: 'ai' | 'user' = 'ai',
  ) {
    const id = Number(
      sqlite
        .prepare(
          `INSERT INTO contract (kind, title, provider_id, contract_number, origin)
           VALUES ('vertrag', ?, ?, ?, ?)`,
        )
        .run(title, senderId(provider), `V-${title.length}81`, origin)
        .lastInsertRowid,
    )
    for (const documentId of documentIds)
      sqlite
        .prepare(
          `INSERT INTO contract_document (contract_id, document_id, origin) VALUES (?, ?, ?)`,
        )
        .run(id, documentId, origin)
    return id
  }

  return {
    app,
    config,
    sqlite,
    send,
    letter,
    newCase,
    payment,
    contract,
    senderId,
    setClock: (next: () => Date) => {
      clock = next
    },
  }
}

export type TrashApp = Awaited<ReturnType<typeof startTrashApp>>
