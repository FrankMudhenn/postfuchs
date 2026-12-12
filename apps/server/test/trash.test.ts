import { expectedFrom } from './payment-seen-fixture.js'
// Issue #81: letters go to the trash first, come back unchanged, and are
// deleted for good with everything only they had.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { openDatabase } from '../src/database.js'
import { sweepTrash } from '../src/trash/trash.js'
import { shownAiSettings } from './api-client.js'
import { readAnalysisRevision } from './app-fixture.js'
import { startTrashApp, type TrashApp } from './trash-fixture.js'

// When the user last saw the trash before deleting for good: the test clock.
const seen = '2026-11-22T11:00:00.000Z'

/** A letter with everything the trash must hide and bring back. */
function fullLetter(context: TrashApp) {
  const caseId = context.newCase('Rechnung Quokkatarif', 'Quokka Versand GmbH')
  const letter = context.letter({
    summary: 'Rechnung Quokkatarif November',
    ocrText: 'Erfundene Rechnung Wombatmuster',
    caseId,
    tags: [
      { name: 'Wombat', origin: 'user' },
      { name: 'Quokkasteuer', origin: 'ai' },
    ],
    userFields: ['summary'],
  })
  const paymentId = context.payment({
    caseId,
    documentId: letter.id,
    amountCents: 12345,
  })
  const contractId = context.contract('Quokka Tarif', 'Quokka Versand GmbH', [
    letter.id,
  ])
  return { ...letter, caseId, paymentId, contractId }
}

async function json<T>(context: TrashApp, url: string) {
  const response = await context.send('GET', url)
  expect(response.statusCode).toBe(200)
  return response.json<T>()
}

type DocumentList = {
  items: { id: number; tags: { name: string }[] }[]
  total: number
}
type Filters = {
  senders: { name: string }[]
  tags: { name: string }[]
  cases: { id: number }[]
}

async function visible(context: TrashApp) {
  const list = await json<DocumentList>(context, '/api/documents')
  const search = await json<DocumentList>(
    context,
    '/api/documents?q=Wombatmuster',
  )
  const filters = await json<Filters>(context, '/api/documents/filters')
  const payments = await json<{
    items: { id: number }[]
    summary: { openCount: number }
  }>(context, '/api/payments')
  const contracts = await json<{ id: number }[]>(context, '/api/contracts')
  return {
    letters: list.items.map(({ id }) => id),
    found: search.items.map(({ id }) => id),
    senders: filters.senders.map(({ name }) => name),
    tags: filters.tags.map(({ name }) => name),
    cases: filters.cases.map(({ id }) => id),
    payments: payments.items.map(({ id }) => id),
    openCount: payments.summary.openCount,
    contracts: contracts.map(({ id }) => id),
  }
}

describe('moving letters into the trash', () => {
  it('hides a letter from filing, search, filters, payments, cases and contracts, and lists it in the trash', async () => {
    const context = await startTrashApp()
    const letter = fullLetter(context)
    const other = context.letter({ sender: 'Stadtwerke Beispiel' })

    expect(await visible(context)).toEqual({
      letters: [other.id, letter.id],
      found: [letter.id],
      senders: ['Quokka Versand GmbH', 'Stadtwerke Beispiel'],
      tags: ['Quokkasteuer', 'Wombat'],
      cases: [letter.caseId],
      payments: [letter.paymentId],
      openCount: 1,
      contracts: [letter.contractId],
    })

    const moved = await context.send('POST', '/api/trash', { ids: [letter.id] })
    expect(moved.statusCode).toBe(200)
    expect(moved.json()).toEqual({ count: 1 })

    expect(await visible(context)).toEqual({
      letters: [other.id],
      found: [],
      senders: ['Stadtwerke Beispiel'],
      tags: [],
      cases: [],
      payments: [],
      openCount: 0,
      contracts: [],
    })
    const detail = await context.send('GET', `/api/documents/${letter.id}`)
    expect(detail.statusCode).toBe(404)
    expect(detail.json()).toEqual({
      message: 'Dieser Brief liegt im Papierkorb.',
      code: 'in-trash',
      messageCode: 'in-trash',
    })
    expect(
      (await context.send('GET', `/api/payments/${letter.paymentId}`))
        .statusCode,
    ).toBe(404)
    expect(
      (await context.send('GET', `/api/contracts/${letter.contractId}`))
        .statusCode,
    ).toBe(404)

    expect(await json(context, '/api/trash')).toEqual({
      retentionDays: 30,
      listedAt: '2026-11-22T11:00:00.000Z',
      items: [
        {
          id: letter.id,
          letterDate: '2026-11-01',
          receivedAt: '2026-11-02 09:00:00',
          senderName: 'Quokka Versand GmbH',
          summary: 'Rechnung Quokkatarif November',
          originalFileName: 'scan-1.pdf',
          source: 'scan',
          legacy: false,
          deletedAt: '2026-11-22T11:00:00.000Z',
          deletedBy: 'erika.papierkorb',
          purgeAt: '2026-12-22T11:00:00.000Z',
          rescannedAt: null,
          openPayments: 1,
          paidPayments: 0,
          purgeStartedAt: null,
        },
      ],
    })
  })

  it('asks with the number of letters and of their open and paid payments', async () => {
    const context = await startTrashApp()
    const letter = fullLetter(context)
    const paidCase = context.newCase('Bezahlt', 'Quokka Versand GmbH')
    const paid = context.letter({ caseId: paidCase })
    context.payment({
      caseId: paidCase,
      documentId: paid.id,
      status: 'bezahlt',
      paidAt: '2026-11-10',
      settledAt: '2026-11-10 10:00:00.000',
    })
    const plain = context.letter()
    const preview = await context.send('POST', '/api/trash/preview', {
      ids: [letter.id, paid.id, plain.id],
    })
    expect(preview.json()).toEqual({
      count: 3,
      openPayments: 1,
      paidPayments: 1,
    })
  })

  it('moves all chosen letters or none', async () => {
    const context = await startTrashApp()
    const first = context.letter()
    const second = context.letter()
    expect(
      (await context.send('POST', '/api/trash', { ids: [second.id] }))
        .statusCode,
    ).toBe(200)
    const both = await context.send('POST', '/api/trash', {
      ids: [first.id, second.id],
    })
    expect(both.statusCode).toBe(409)
    expect((await visible(context)).letters).toEqual([first.id])
    expect(
      (await context.send('POST', '/api/trash', { ids: [first.id, 999] }))
        .statusCode,
    ).toBe(409)
    expect(
      (await context.send('POST', '/api/trash', { ids: [first.id, first.id] }))
        .statusCode,
    ).toBe(400)
  })

  it('brings a restored letter back with tags, case, payment, contract and corrections', async () => {
    const context = await startTrashApp()
    const letter = fullLetter(context)
    const other = context.letter({ sender: 'Stadtwerke Beispiel' })
    await context.send('POST', '/api/trash', { ids: [letter.id] })

    const restored = await context.send('POST', '/api/trash/restore', {
      ids: [letter.id],
    })
    expect(restored.json()).toEqual({ count: 1 })

    expect(await visible(context)).toEqual({
      letters: [other.id, letter.id],
      found: [letter.id],
      senders: ['Quokka Versand GmbH', 'Stadtwerke Beispiel'],
      tags: ['Quokkasteuer', 'Wombat'],
      cases: [letter.caseId],
      payments: [letter.paymentId],
      openCount: 1,
      contracts: [letter.contractId],
    })
    expect(
      await json<{
        summary: string
        userFields: string[]
        tags: { name: string; origin: string }[]
        case: { id: number } | null
        contracts: { id: number }[]
      }>(context, `/api/documents/${letter.id}`),
    ).toMatchObject({
      summary: 'Rechnung Quokkatarif November',
      userFields: ['summary'],
      tags: [
        { name: 'Quokkasteuer', origin: 'ai' },
        { name: 'Wombat', origin: 'user' },
      ],
      case: { id: letter.caseId },
      contracts: [{ id: letter.contractId }],
    })
    expect(
      await json<{ status: string; documentId: number; letterDeletedAt: null }>(
        context,
        `/api/payments/${letter.paymentId}`,
      ),
    ).toMatchObject({
      status: 'offen',
      documentId: letter.id,
      letterDeletedAt: null,
    })
    expect(await json(context, '/api/trash')).toEqual({
      retentionDays: 30,
      listedAt: '2026-11-22T11:00:00.000Z',
      items: [],
    })
  })
})

describe('changing a letter in the trash', () => {
  it('refuses every change to the letter and its payments', async () => {
    const context = await startTrashApp()
    const letter = fullLetter(context)
    const paidCase = context.newCase('Bezahlt', 'Quokka Versand GmbH')
    const paidLetter = context.letter({ caseId: paidCase })
    const paid = context.payment({
      caseId: paidCase,
      documentId: paidLetter.id,
      status: 'bezahlt',
      settledAt: '2026-11-10 10:00:00.000',
    })
    const expected = await expectedFrom(context.send, [letter.paymentId])
    await context.send('POST', '/api/trash', {
      ids: [letter.id, paidLetter.id],
    })
    const before = context.sqlite
      .prepare('SELECT * FROM document ORDER BY id')
      .all()
    const tagsBefore = context.sqlite
      .prepare('SELECT * FROM document_tag ORDER BY document_id, tag_id')
      .all()

    const inTrash = {
      message: 'Dieser Brief liegt im Papierkorb.',
      code: 'in-trash',
      messageCode: 'in-trash',
    }
    const settings = await shownAiSettings(context.send)
    const analysisClickBody = () => ({
      revision: readAnalysisRevision(context.sqlite, letter.id),
    })
    for (const [method, url, payload] of [
      ['PATCH', `/api/documents/${letter.id}`, { summary: 'Geändert' }],
      ['POST', `/api/documents/${letter.id}/tags`, { name: 'Neu' }],
      ['DELETE', `/api/documents/${letter.id}/tags/1`, undefined],
      ['PUT', `/api/documents/${letter.id}/case`, { caseId: null }],
      ['PUT', `/api/documents/${letter.id}/legacy`, { legacy: true }],
      [
        'PUT',
        `/api/documents/${letter.id}/contracts/${letter.contractId}`,
        undefined,
      ],
      [
        'DELETE',
        `/api/documents/${letter.id}/contracts/${letter.contractId}`,
        undefined,
      ],
      ['POST', `/api/documents/${letter.id}/retry`, analysisClickBody],
      [
        'POST',
        `/api/documents/${letter.id}/reanalyze`,
        () => ({ ...analysisClickBody(), settings }),
      ],
      ['GET', `/api/documents/${letter.id}/pdf`, undefined],
      ['GET', `/api/documents/${letter.id}/pages/1`, undefined],
    ] as const) {
      const response = await context.send(
        method,
        url,
        typeof payload === 'function' ? payload() : payload,
      )
      expect({
        url,
        method,
        status: response.statusCode,
        body: response.json(),
      }).toEqual({
        url,
        method,
        status: 404,
        body: inTrash,
      })
    }

    const settle = await context.send('POST', '/api/payments/settle', {
      ids: [letter.paymentId],
      expected,
      status: 'bezahlt',
      paidAt: null,
      note: null,
    })
    expect(settle.statusCode).toBe(409)
    const reopen = await context.send('POST', '/api/payments/reopen', {
      ids: [paid],
      settledAt: '2026-11-10 10:00:00.000',
    })
    expect(reopen.statusCode).toBe(409)
    expect(reopen.json()).toEqual({
      code: 'letter-deleted',
      message:
        'Der Brief zu dieser Zahlung liegt im Papierkorb oder ist gelöscht. Sie lässt sich deshalb nicht ändern.',
    })

    expect(
      context.sqlite.prepare('SELECT * FROM document ORDER BY id').all(),
    ).toEqual(before)
    expect(
      context.sqlite
        .prepare('SELECT * FROM document_tag ORDER BY document_id, tag_id')
        .all(),
    ).toEqual(tagsBefore)
    expect(
      context.sqlite
        .prepare('SELECT id, status FROM payment ORDER BY id')
        .all(),
    ).toEqual([
      { id: letter.paymentId, status: 'offen' },
      { id: paid, status: 'bezahlt' },
    ])
  })
})

describe('deleting letters for good', () => {
  it.skipIf(process.getuid?.() === 0)(
    'keeps a letter marked for purge when its cached image cannot be removed and retries at the next sweep',
    async () => {
      const context = await startTrashApp()
      const { id, sha256 } = context.letter()
      const cached = join(context.config.archiveDir, '.vorschau', sha256)
      const image = join(cached, 'seite-001.jpg')
      mkdirSync(cached, { recursive: true })
      writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff]))
      expect(
        (await context.send('POST', '/api/trash', { ids: [id] })).statusCode,
      ).toBe(200)

      chmodSync(cached, 0o500)
      try {
        const result = await context.send('POST', '/api/trash/purge', {
          ids: [id],
          seenAt: seen,
        })
        expect(result.statusCode).toBe(500)
        expect(
          context.sqlite
            .prepare('SELECT purge_started_at FROM document WHERE id = ?')
            .get(id),
        ).toEqual({
          purge_started_at: '2026-11-22T11:00:00.000Z',
        })
        expect(existsSync(image)).toBe(true)
      } finally {
        if (existsSync(cached)) chmodSync(cached, 0o700)
      }

      const database = openDatabase(context.config.dataDir)
      onTestFinished(() => {
        database.sqlite.close()
      })
      expect(
        await sweepTrash(
          database,
          context.config.archiveDir,
          new Date('2026-11-22T12:00:00.000Z'),
          context.app.log,
        ),
      ).toBe(1)
      expect(context.sqlite.prepare('SELECT id FROM document').all()).toEqual(
        [],
      )
      expect(existsSync(cached)).toBe(false)
    },
  )

  it('purges the row when a file blocks the preview cache directory', async () => {
    const context = await startTrashApp()
    const { id } = context.letter()
    writeFileSync(
      join(context.config.archiveDir, '.vorschau'),
      'Erfundene Datei',
    )
    await context.send('POST', '/api/trash', { ids: [id] })

    const purged = await context.send('POST', '/api/trash/purge', {
      ids: [id],
      seenAt: seen,
    })
    expect(purged.statusCode).toBe(200)
    expect(purged.json()).toEqual({ count: 1 })
    expect(context.sqlite.prepare('SELECT id FROM document').all()).toEqual([])
  })

  it('removes cached previews when the stored original path is unexpected', async () => {
    const context = await startTrashApp()
    const { directory, id, sha256 } = context.letter()
    context.sqlite
      .prepare('UPDATE document SET original_path = ? WHERE id = ?')
      .run('2026/11/abweichender-ordner/original.pdf', id)
    const cached = join(context.config.archiveDir, '.vorschau', sha256)
    mkdirSync(cached, { recursive: true })
    writeFileSync(
      join(cached, 'seite-001.jpg'),
      Buffer.from([0xff, 0xd8, 0xff]),
    )
    await context.send('POST', '/api/trash', { ids: [id] })

    const purged = await context.send('POST', '/api/trash/purge', {
      ids: [id],
      seenAt: seen,
    })
    expect(purged.statusCode).toBe(200)
    expect(purged.json()).toEqual({ count: 1 })
    expect(context.sqlite.prepare('SELECT id FROM document').all()).toEqual([])
    expect(existsSync(cached)).toBe(false)
    expect(existsSync(join(directory, 'original.pdf'))).toBe(true)
  })

  it('removes the files and every row only this letter had, and keeps what others use', async () => {
    const context = await startTrashApp()
    const letter = fullLetter(context)
    // Uses the user's tag and the same sender, so both stay.
    const other = context.letter({ tags: [{ name: 'Wombat', origin: 'user' }] })
    const own = context.letter({
      sender: 'Einmalverlag',
      tags: [{ name: 'Nureinmal', origin: 'ai' }],
    })
    context.sqlite
      .prepare(
        `INSERT INTO analysis_run (document_id, started_at, outcome) VALUES (?, '2026-11-02', 'complete')`,
      )
      .run(own.id)
    const userSender = context.letter({
      sender: 'Von Hand GmbH',
      senderOrigin: 'user',
    })
    const cached = join(context.config.archiveDir, '.vorschau', letter.sha256)
    mkdirSync(cached, { recursive: true })
    writeFileSync(
      join(cached, 'seite-001.jpg'),
      Buffer.from([0xff, 0xd8, 0xff]),
    )
    await context.send('POST', '/api/trash', {
      ids: [letter.id, own.id, userSender.id],
    })

    const purged = await context.send('POST', '/api/trash/purge', {
      ids: [letter.id, own.id, userSender.id],
      seenAt: seen,
    })
    expect(purged.statusCode).toBe(200)
    expect(purged.json()).toEqual({ count: 3 })

    for (const gone of [letter, own, userSender])
      expect(existsSync(gone.directory)).toBe(false)
    expect(existsSync(cached)).toBe(false)
    expect(
      readFileSync(join(other.directory, 'original.pdf'), 'utf8'),
    ).toContain('erfundener Brief 2')
    const ids = (sql: string) =>
      context.sqlite.prepare(sql).pluck().all() as unknown[]
    expect(ids('SELECT id FROM document ORDER BY id')).toEqual([other.id])
    expect(ids('SELECT rowid FROM document_fts ORDER BY rowid')).toEqual([
      other.id,
    ])
    expect(
      ids(
        "SELECT rowid FROM document_fts WHERE document_fts MATCH 'Wombatmuster'",
      ),
    ).toEqual([])
    expect(ids('SELECT document_id FROM document_tag')).toEqual([other.id])
    expect(ids('SELECT name FROM tag ORDER BY name')).toEqual(['Wombat'])
    expect(ids('SELECT name FROM sender ORDER BY name')).toEqual([
      'Quokka Versand GmbH',
      'Von Hand GmbH',
    ])
    expect(ids('SELECT count(*) FROM payment')).toEqual([0])
    expect(ids('SELECT count(*) FROM analysis_run')).toEqual([0])
    expect(ids('SELECT count(*) FROM contract_document')).toEqual([0])
    // The contract the analysis made for this letter alone, and the case.
    expect(ids('SELECT count(*) FROM contract')).toEqual([0])
    expect(ids('SELECT count(*) FROM "case"')).toEqual([0])
    expect(await json(context, '/api/trash')).toEqual({
      retentionDays: 30,
      listedAt: '2026-11-22T11:00:00.000Z',
      items: [],
    })
    const detail = await context.send('GET', `/api/documents/${letter.id}`)
    expect(detail.statusCode).toBe(404)
    expect(detail.json<{ code?: string }>().code).toBe('letter-not-found')
  })

  it('keeps contracts and cases the user made, and an AI sender still used elsewhere', async () => {
    const context = await startTrashApp()
    const userCase = context.newCase(
      'Eigener Vorgang',
      'Quokka Versand GmbH',
      'user',
    )
    const letter = context.letter({ caseId: userCase })
    const keptContract = context.contract(
      'Von Hand',
      'Quokka Versand GmbH',
      [letter.id],
      'user',
    )
    context.letter({ sender: 'Quokka Versand GmbH' })
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [letter.id],
      seenAt: seen,
    })
    expect(
      context.sqlite.prepare('SELECT id, title FROM "case"').all(),
    ).toEqual([{ id: userCase, title: 'Eigener Vorgang' }])
    expect(
      context.sqlite.prepare('SELECT id FROM contract').pluck().all(),
    ).toEqual([keptContract])
    expect(
      context.sqlite.prepare('SELECT name FROM sender').pluck().all(),
    ).toEqual(['Quokka Versand GmbH'])
  })

  it('keeps a paid payment in the history without its letter, still warning about paying twice', async () => {
    const context = await startTrashApp()
    const paidCase = context.newCase('Rechnung R-4711', 'Quokka Versand GmbH')
    const paidLetter = context.letter({
      caseId: paidCase,
      letterDate: '2026-10-05',
      summary: 'Rechnung R-4711 Quokkatarif',
      invoiceNumber: 'R-4711',
    })
    const paid = context.payment({
      caseId: paidCase,
      documentId: paidLetter.id,
      amountCents: 4711,
      status: 'bezahlt',
      paidAt: '2026-10-20',
      settledAt: '2026-10-20 18:00:00.000',
    })
    // A remainder the user confirmed (#35) stays with the paid payment.
    context.sqlite
      .prepare(
        `UPDATE payment SET remainder_cents = 711, remainder_basis_cents = 4711,
           remainder_confirmed_at = '2026-10-19 09:00:00.000' WHERE id = ?`,
      )
      .run(paid)
    const notToPayCase = context.newCase('Gutschrift', 'Quokka Versand GmbH')
    const notToPayLetter = context.letter({ caseId: notToPayCase })
    const notToPay = context.payment({
      caseId: notToPayCase,
      documentId: notToPayLetter.id,
      status: 'nicht_zu_bezahlen',
      settledAt: '2026-10-21 18:00:00.000',
    })
    const moved = await context.send('POST', '/api/trash', {
      ids: [paidLetter.id, notToPayLetter.id],
    })
    expect(moved.json()).toEqual({ count: 2 })
    // In the trash the letter can still be restored, and the list says so.
    expect(
      (
        await json<{ items: { id: number; letterInTrash: boolean }[] }>(
          context,
          '/api/payments?ansicht=erledigt',
        )
      ).items.map(({ id, letterInTrash }) => ({ id, letterInTrash })),
    ).toEqual([{ id: paid, letterInTrash: true }])
    const purged = await context.send('POST', '/api/trash/purge', {
      ids: [paidLetter.id, notToPayLetter.id],
      seenAt: seen,
    })
    expect(purged.json()).toEqual({ count: 2 })

    // A new invoice with the same number from the same sender.
    const newCase = context.newCase(
      'Rechnung R-4711 erneut',
      'Quokka Versand GmbH',
    )
    const newLetter = context.letter({
      caseId: newCase,
      invoiceNumber: 'R-4711',
      letterDate: '2026-11-15',
    })
    const open = context.payment({
      caseId: newCase,
      documentId: newLetter.id,
      amountCents: 4711,
    })

    const settled = await json<{
      items: {
        id: number
        documentId: number | null
        letterDeletedAt: string | null
        letterDate: string | null
        occasion: string | null
        sender: { name: string } | null
        paidAt: string | null
      }[]
    }>(context, '/api/payments?ansicht=erledigt')
    expect(settled.items).toEqual([
      expect.objectContaining({
        id: paid,
        status: 'bezahlt',
        documentId: null,
        letterDeletedAt: '2026-11-22T11:00:00.000Z',
        letterInTrash: false,
        letterDate: '2026-10-05',
        occasion: 'Rechnung R-4711 Quokkatarif',
        sender: { id: expect.any(Number), name: 'Quokka Versand GmbH' },
        paidAt: '2026-10-20',
      }),
    ])
    expect(
      context.sqlite
        .prepare('SELECT id FROM payment ORDER BY id')
        .pluck()
        .all(),
    ).toEqual([paid, open])
    expect(
      context.sqlite
        .prepare(
          `SELECT document_id AS documentId, status, paid_at AS paidAt,
             remainder_cents AS remainderCents,
             remainder_basis_cents AS remainderBasisCents,
             remainder_confirmed_at AS remainderConfirmedAt,
             deleted_letter_invoice_number AS invoice,
             deleted_letter_doc_type AS docType
           FROM payment WHERE id = ?`,
        )
        .get(paid),
    ).toEqual({
      documentId: null,
      status: 'bezahlt',
      paidAt: '2026-10-20',
      remainderCents: 711,
      remainderBasisCents: 4711,
      remainderConfirmedAt: '2026-10-19 09:00:00.000',
      invoice: 'R-4711',
      docType: 'rechnung',
    })
    expect(notToPay).toBeGreaterThan(paid)

    const openList = await json<{
      items: {
        id: number
        duplicates: { paymentId: number; documentId: number | null }[]
      }[]
    }>(context, '/api/payments')
    expect(openList.items).toEqual([
      expect.objectContaining({
        id: open,
        duplicates: [
          expect.objectContaining({ paymentId: paid, documentId: null }),
        ],
      }),
    ])
    // Reopening a payment without its letter is refused.
    const reopen = await context.send('POST', '/api/payments/reopen', {
      ids: [paid],
      settledAt: '2026-10-20 18:00:00.000',
    })
    expect(reopen.statusCode).toBe(409)
  })

  it('lets a paid claim keep holding back an older reminder after its letter was deleted', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-77', 'Quokka Versand GmbH')
    const invoice = context.letter({ caseId, letterDate: '2026-10-01' })
    context.payment({
      caseId,
      documentId: invoice.id,
      amountCents: 7700,
      status: 'bezahlt',
      paidAt: '2026-10-10',
      settledAt: '2026-10-10 18:00:00.000',
    })
    // A reminder dated before the payment, scanned later: superseded.
    const reminder = context.letter({ caseId, letterDate: '2026-10-05' })
    const reminderPayment = context.payment({
      caseId,
      documentId: reminder.id,
      amountCents: 7700,
      status: 'ersetzt',
    })
    expect(
      (await context.send('POST', '/api/trash', { ids: [invoice.id] })).json(),
    ).toEqual({ count: 1 })
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [invoice.id],
          seenAt: seen,
        })
      ).json(),
    ).toEqual({ count: 1 })
    expect(
      context.sqlite
        .prepare(
          'SELECT document_id, status FROM payment WHERE case_id = ? ORDER BY id',
        )
        .all(caseId),
    ).toEqual([
      { document_id: null, status: 'bezahlt' },
      { document_id: reminder.id, status: 'ersetzt' },
    ])
    expect(
      context.sqlite
        .prepare('SELECT status FROM payment WHERE id = ?')
        .pluck()
        .get(reminderPayment),
    ).toBe('ersetzt')
    expect(
      (await json<{ items: unknown[] }>(context, '/api/payments')).items,
    ).toEqual([])
  })

  it('keeps the case of another letter in the trash, so it comes back with it', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-12', 'Quokka Versand GmbH')
    const invoice = context.letter({ caseId })
    context.payment({ caseId, documentId: invoice.id })
    // A covering letter of the same case, without a payment of its own.
    const covering = context.letter({ caseId })
    await context.send('POST', '/api/trash', { ids: [invoice.id, covering.id] })
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [invoice.id],
          seenAt: seen,
        })
      ).json(),
    ).toEqual({ count: 1 })
    await context.send('POST', '/api/trash/restore', { ids: [covering.id] })
    expect(
      await json<{ case: { id: number; title: string } | null }>(
        context,
        `/api/documents/${covering.id}`,
      ),
    ).toMatchObject({ case: { id: caseId, title: 'Rechnung R-12' } })
  })

  it('keeps the case of a letter in the trash when the other letter moves to another case', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-14', 'Quokka Versand GmbH')
    const invoice = context.letter({ caseId })
    context.payment({ caseId, documentId: invoice.id })
    const covering = context.letter({ caseId })
    await context.send('POST', '/api/trash', { ids: [covering.id] })
    // By hand, the invoice (with the payment) leaves the case.
    expect(
      (
        await context.send('PUT', `/api/documents/${invoice.id}/case`, {
          title: 'Neuer Vorgang',
        })
      ).statusCode,
    ).toBe(200)
    await context.send('POST', '/api/trash/restore', { ids: [covering.id] })
    expect(
      await json<{ case: { id: number } | null }>(
        context,
        `/api/documents/${covering.id}`,
      ),
    ).toMatchObject({ case: { id: caseId } })
  })

  it('keeps the case of the other letters when the letter with the payment is deleted for good', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-15', 'Quokka Versand GmbH')
    const invoice = context.letter({ caseId })
    context.payment({ caseId, documentId: invoice.id })
    const covering = context.letter({ caseId })
    await context.send('POST', '/api/trash', { ids: [invoice.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [invoice.id],
      seenAt: seen,
    })
    expect(
      await json<{ case: { id: number } | null }>(
        context,
        `/api/documents/${covering.id}`,
      ),
    ).toMatchObject({ case: { id: caseId } })
  })

  it('shows no case the analysis made once its only letter is gone, though its paid payment stays', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-16', 'Quokka Versand GmbH')
    const invoice = context.letter({ caseId })
    context.payment({
      caseId,
      documentId: invoice.id,
      status: 'bezahlt',
      settledAt: '2026-11-10 10:00:00.000',
    })
    const handMade = context.newCase('Von Hand, noch leer', null, 'user')
    await context.send('POST', '/api/trash', { ids: [invoice.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [invoice.id],
      seenAt: seen,
    })
    expect(
      context.sqlite.prepare('SELECT id FROM "case" ORDER BY id').pluck().all(),
    ).toEqual([caseId, handMade])
    expect(
      (
        await json<{ cases: { id: number }[] }>(
          context,
          '/api/documents/filters',
        )
      ).cases.map(({ id }) => id),
    ).toEqual([handMade])
  })

  it.each([
    [
      'a confirmed IBAN',
      `INSERT INTO sender_iban (sender_id, iban, confirmed_at)
         VALUES (@sender, 'DE89370400440532013000', '2026-11-01 10:00:00')`,
    ],
    [
      'a spelling added by hand',
      `INSERT INTO sender_alias (sender_id, name, normalized_name)
         VALUES (@sender, 'Bestätigt Wasserwerke', 'bestaetigt wasserwerke')`,
    ],
    [
      'a number added by hand',
      `INSERT INTO sender_reference (sender_id, kind, value)
         VALUES (@sender, 'kunde', 'K-81')`,
    ],
    [
      'a note',
      `UPDATE sender SET notes = 'Ruft nie zurück' WHERE id = @sender`,
    ],
    [
      'details changed by hand',
      `UPDATE sender SET user_fields = '["phone"]' WHERE id = @sender`,
    ],
    [
      'a dismissed merge suggestion',
      `INSERT INTO sender_suggestion_dismissed (sender_id, other_sender_id)
         VALUES (@other, @sender)`,
    ],
  ])(
    'keeps a sender the analysis created once it has %s, after its only letter is deleted',
    async (_label, touch) => {
      const context = await startTrashApp()
      // Created first, so its number is below the touched sender's.
      const other = context.senderId('Anderer Absender')
      context.letter({ sender: 'Anderer Absender' })
      const letter = context.letter({ sender: 'Bestätigt Wasser AG' })
      const sender = context.senderId('Bestätigt Wasser AG')
      context.sqlite.prepare(touch).run({ sender, other })
      await context.send('POST', '/api/trash', { ids: [letter.id] })
      expect(
        (
          await context.send('POST', '/api/trash/purge', {
            ids: [letter.id],
            seenAt: seen,
          })
        ).json(),
      ).toEqual({ count: 1 })
      expect(
        context.sqlite
          .prepare('SELECT name FROM sender ORDER BY id')
          .pluck()
          .all(),
      ).toEqual(['Anderer Absender', 'Bestätigt Wasser AG'])
    },
  )

  it('removes the creditor the analysis created only for the deleted letter, and keeps one still named elsewhere', async () => {
    const context = await startTrashApp()
    const letter = context.letter({ sender: 'Quokka Inkasso GmbH' })
    const kept = context.letter({ sender: 'Zweites Inkasso GmbH' })
    const creditor = context.senderId('Nur Gläubiger AG')
    const shared = context.senderId('Geteilter Gläubiger AG')
    context.sqlite
      .prepare('UPDATE document SET creditor_id = ? WHERE id = ?')
      .run(creditor, letter.id)
    const third = context.letter({ sender: 'Drittes Inkasso GmbH' })
    context.sqlite
      .prepare('UPDATE document SET creditor_id = ? WHERE id IN (?, ?)')
      .run(shared, kept.id, third.id)
    await context.send('POST', '/api/trash', { ids: [letter.id, kept.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [letter.id, kept.id],
      seenAt: seen,
    })
    expect(
      context.sqlite
        .prepare('SELECT name FROM sender ORDER BY id')
        .pluck()
        .all(),
    ).toEqual(['Geteilter Gläubiger AG', 'Drittes Inkasso GmbH'])
  })

  it('removes a sender the analysis kept only on the removed case', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Rechnung R-13', 'Nurvorgang AG')
    // The sender was removed from the letter by hand, the case still names it.
    const letter = context.letter({ caseId, sender: null })
    context.payment({ caseId, documentId: letter.id })
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [letter.id],
      seenAt: seen,
    })
    expect(
      context.sqlite.prepare('SELECT name FROM sender').pluck().all(),
    ).toEqual([])
    expect(
      context.sqlite.prepare('SELECT count(*) FROM "case"').pluck().get(),
    ).toBe(0)
  })

  it('gives a letter scanned again while in the trash its 30 days anew', async () => {
    const context = await startTrashApp()
    const letter = context.letter()
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    context.sqlite
      .prepare(
        `UPDATE document SET rescanned_at = '2026-12-20T08:00:00.000Z' WHERE id = ?`,
      )
      .run(letter.id)
    expect(
      (await json<{ items: { purgeAt: string }[] }>(context, '/api/trash'))
        .items[0]?.purgeAt,
    ).toBe('2027-01-19T08:00:00.000Z')
    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date('2026-12-22T11:00:00.000Z'),
        context.app.log,
      ),
    ).toBe(0)
    expect(existsSync(letter.directory)).toBe(true)
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date('2027-01-19T08:00:00.000Z'),
        context.app.log,
      ),
    ).toBe(1)
  })

  it('deletes letters after 30 days in the trash by itself, not a second earlier', async () => {
    const context = await startTrashApp()
    const letter = context.letter()
    const kept = context.letter()
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    context.setClock(() => new Date('2026-11-23T11:00:00.000Z'))
    await context.send('POST', '/api/trash', { ids: [kept.id] })

    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    const logger = context.app.log

    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date('2026-12-22T10:59:59.999Z'),
        logger,
      ),
    ).toBe(0)
    expect(existsSync(letter.directory)).toBe(true)
    expect(
      await sweepTrash(
        database,
        context.config.archiveDir,
        new Date('2026-12-22T11:00:00.000Z'),
        logger,
      ),
    ).toBe(1)
    expect(existsSync(letter.directory)).toBe(false)
    expect(existsSync(kept.directory)).toBe(true)
    expect(
      context.sqlite.prepare('SELECT id FROM document').pluck().all(),
    ).toEqual([kept.id])
  })
})

describe('the database file after deleting for good', () => {
  it('no longer contains the text of the letter after the next sweep', async () => {
    const context = await startTrashApp()
    const letter = context.letter({
      summary: 'Erfundene Kurzfassung Schnabeltiergeheimnis',
      ocrText: 'Erfundener Brieftext Ameisenigelgeheimnis',
    })
    context.letter({ summary: 'Bleibt da', ocrText: 'Erfundener Rest' })
    const files = () =>
      ['postfuchs.sqlite', 'postfuchs.sqlite-wal']
        .map((name) => join(context.config.dataDir, name))
        .filter((path) => existsSync(path))
        .map((path) => readFileSync(path).toString('latin1'))
        .join('')
    expect(files()).toContain('Ameisenigelgeheimnis')
    expect(files()).toContain('ameisenigelgeheimnis')
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [letter.id],
          seenAt: seen,
        })
      ).json(),
    ).toEqual({ count: 1 })
    // The request does not wait for compacting; the next sweep does it.
    const database = openDatabase(context.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    await sweepTrash(
      database,
      context.config.archiveDir,
      new Date('2026-11-22T12:00:00.000Z'),
      context.app.log,
    )
    expect(files()).not.toContain('Ameisenigelgeheimnis')
    expect(files()).not.toContain('Schnabeltiergeheimnis')
    // The full-text index keeps words in lower case.
    expect(files()).not.toContain('ameisenigelgeheimnis')
    expect(files()).not.toContain('schnabeltiergeheimnis')
  })
})

describe('trusted bank accounts and deleting letters (#19, #81)', () => {
  // Invented, valid test IBANs.
  const accountA = 'DE89370400440532013000'
  const accountB = 'DE02120300000000202051'

  /** A sender whose first letter named account A (paid), and a newer letter naming B (open). */
  async function sender(context: TrashApp) {
    const firstCase = context.newCase('Rechnung 1', 'Wasser Muster AG')
    const first = context.letter({
      sender: 'Wasser Muster AG',
      caseId: firstCase,
      letterDate: '2026-09-01',
      receivedAt: '2026-09-02 09:00:00',
    })
    context.payment({
      caseId: firstCase,
      documentId: first.id,
      iban: accountA,
      status: 'bezahlt',
      settledAt: '2026-09-10 10:00:00.000',
    })
    const secondCase = context.newCase('Rechnung 2', 'Wasser Muster AG')
    const second = context.letter({
      sender: 'Wasser Muster AG',
      caseId: secondCase,
      letterDate: '2026-11-01',
      receivedAt: '2026-11-02 09:00:00',
    })
    const secondPayment = context.payment({
      caseId: secondCase,
      documentId: second.id,
      iban: accountB,
    })
    return { first, secondPayment }
  }

  async function warning(context: TrashApp, paymentId: number) {
    return (
      await json<{ ibanWarning: { trustedIbans: string[] } | null }>(
        context,
        `/api/payments/${paymentId}`,
      )
    ).ibanWarning
  }

  it('keeps warning about a new account once the first letter is deleted for good', async () => {
    const context = await startTrashApp()
    const { first, secondPayment } = await sender(context)
    expect(await warning(context, secondPayment)).toMatchObject({
      trustedIbans: [accountA],
    })
    await context.send('POST', '/api/trash', { ids: [first.id] })
    expect(
      (
        await context.send('POST', '/api/trash/purge', {
          ids: [first.id],
          seenAt: seen,
        })
      ).json(),
    ).toEqual({ count: 1 })
    // The newer letter did not become the "first" one: B still warns.
    expect(await warning(context, secondPayment)).toMatchObject({
      trustedIbans: [accountA],
    })
    // A third letter naming A again needs no warning.
    const thirdCase = context.newCase('Rechnung 3', 'Wasser Muster AG')
    const third = context.letter({
      sender: 'Wasser Muster AG',
      caseId: thirdCase,
      letterDate: '2026-11-10',
      receivedAt: '2026-11-11 09:00:00',
    })
    const thirdPayment = context.payment({
      caseId: thirdCase,
      documentId: third.id,
      iban: accountA,
    })
    expect(await warning(context, thirdPayment)).toBeNull()
  })

  it('changes nothing while the first letter only lies in the trash or is restored', async () => {
    const context = await startTrashApp()
    const { first, secondPayment } = await sender(context)
    await context.send('POST', '/api/trash', { ids: [first.id] })
    expect(await warning(context, secondPayment)).toMatchObject({
      trustedIbans: [accountA],
    })
    await context.send('POST', '/api/trash/restore', { ids: [first.id] })
    expect(await warning(context, secondPayment)).toMatchObject({
      trustedIbans: [accountA],
    })
    expect(
      context.sqlite
        .prepare(
          `SELECT iban_anchor_fixed AS fixed, iban_anchor AS anchor FROM sender
           WHERE name = 'Wasser Muster AG'`,
        )
        .get(),
    ).toEqual({ fixed: 0, anchor: null })
  })

  it('keeps it so that no account is trusted when the first letter named none', async () => {
    const context = await startTrashApp()
    // Known from a letter without an account (e.g. direct debit).
    const first = context.letter({
      sender: 'Wasser Muster AG',
      letterDate: '2026-09-01',
      receivedAt: '2026-09-02 09:00:00',
    })
    const caseId = context.newCase('Rechnung 2', 'Wasser Muster AG')
    const second = context.letter({
      sender: 'Wasser Muster AG',
      caseId,
      letterDate: '2026-11-01',
      receivedAt: '2026-11-02 09:00:00',
    })
    const payment = context.payment({
      caseId,
      documentId: second.id,
      iban: accountB,
    })
    expect(await warning(context, payment)).toMatchObject({ trustedIbans: [] })
    await context.send('POST', '/api/trash', { ids: [first.id] })
    await context.send('POST', '/api/trash/purge', {
      ids: [first.id],
      seenAt: seen,
    })
    // The newer letter's account B did not become trusted by itself.
    expect(await warning(context, payment)).toMatchObject({ trustedIbans: [] })
  })
})

describe('the sender directory and letters in the trash (#19, #81)', () => {
  /** Sender "Doppelt AG" with one paid letter, moved to the trash (and deleted). */
  async function duplicate(context: TrashApp, purge: boolean) {
    const caseId = context.newCase('Rechnung D-1', 'Doppelt AG')
    const letter = context.letter({
      sender: 'Doppelt AG',
      senderOrigin: 'user',
      caseId,
      letterDate: '2026-10-01',
    })
    const payment = context.payment({
      caseId,
      documentId: letter.id,
      amountCents: 4200,
      status: 'bezahlt',
      paidAt: '2026-10-15',
      settledAt: '2026-10-15 10:00:00.000',
    })
    await context.send('POST', '/api/trash', { ids: [letter.id] })
    if (purge)
      await context.send('POST', '/api/trash/purge', {
        ids: [letter.id],
        seenAt: seen,
      })
    return { letter, payment, source: context.senderId('Doppelt AG') }
  }

  it.each([
    ['in the trash', false],
    ['deleted for good', true],
  ])(
    'merges a sender whose paid letter is %s, and the payment goes along',
    async (_label, purge) => {
      const context = await startTrashApp()
      const { payment, source } = await duplicate(context, purge)
      const target = context.senderId('Doppelt Aktiengesellschaft', 'user')
      const merged = await context.send(
        'POST',
        `/api/senders/${target}/merge`,
        { sourceId: source },
      )
      expect(merged.statusCode).toBe(200)
      expect(
        context.sqlite
          .prepare('SELECT deleted_letter_sender_id FROM payment WHERE id = ?')
          .pluck()
          .get(payment),
      ).toBe(target)
      expect(
        context.sqlite.prepare('SELECT id FROM sender').pluck().all(),
      ).toEqual([target])
    },
  )

  it('keeps a paid payment without its letter in the sender history and yearly sums', async () => {
    const context = await startTrashApp()
    const { payment, source } = await duplicate(context, true)
    const detail = await json<{
      history: {
        entries: {
          paymentId: number
          documentId: number | null
          amountCents: number
          occasion: string | null
        }[]
        totals: unknown
      }
    }>(context, `/api/senders/${source}`)
    expect(
      detail.history.entries.map(
        ({ paymentId, documentId, amountCents, occasion }) => ({
          paymentId,
          documentId,
          amountCents,
          occasion,
        }),
      ),
    ).toEqual([
      {
        paymentId: payment,
        documentId: null,
        amountCents: 4200,
        occasion: 'Erfundener Brief 1',
      },
    ])
  })
})

it("keeps the kept sender's trusted account fixed when merging in a sender whose first letter was deleted", async () => {
  const context = await startTrashApp()
  const accountA = 'DE89370400440532013000'
  // The kept sender: its first letter names A.
  const caseId = context.newCase('Rechnung K-1', 'Behalten AG', 'user')
  const kept = context.letter({
    sender: 'Behalten AG',
    senderOrigin: 'user',
    caseId,
    letterDate: '2026-09-01',
    receivedAt: '2026-09-02 09:00:00',
  })
  context.payment({ caseId, documentId: kept.id, iban: accountA })
  const target = context.senderId('Behalten AG')
  // The other sender: a letter of it was deleted for good, nothing vouched for.
  const source = context.senderId('Behalten Aktiengesellschaft', 'user')
  context.sqlite
    .prepare(
      `UPDATE sender SET iban_anchor_fixed = 1, iban_anchor = NULL WHERE id = ?`,
    )
    .run(source)
  expect(
    (
      await context.send('POST', `/api/senders/${target}/merge`, {
        sourceId: source,
      })
    ).statusCode,
  ).toBe(200)
  expect(
    context.sqlite
      .prepare(
        `SELECT iban_anchor_fixed AS fixed, iban_anchor AS anchor FROM sender WHERE id = ?`,
      )
      .get(target),
  ).toEqual({ fixed: 1, anchor: null })
})

it('splits a sender a letter of which was deleted for good without trusting an account by itself', async () => {
  const context = await startTrashApp()
  const keep = context.senderId('Muster Energie', 'user')
  const wrong = context.senderId('Muster Entsorgung', 'user')
  const letter = context.letter({ sender: 'Muster Entsorgung' })
  context.sqlite
    .prepare(
      `UPDATE document SET sender_name_read = 'Muster Entsorgung GmbH' WHERE id = ?`,
    )
    .run(letter.id)
  await context.send('POST', `/api/senders/${keep}/merge`, { sourceId: wrong })
  // A letter of the merged sender was deleted for good before.
  context.sqlite
    .prepare(
      `UPDATE sender SET iban_anchor_fixed = 1, iban_anchor = NULL WHERE id = ?`,
    )
    .run(keep)
  const split = await context.send('POST', `/api/senders/${keep}/split`, {
    spelling: 'Muster Entsorgung',
  })
  expect(split.statusCode).toBe(201)
  const newId = split.json<{ id: number }>().id
  expect(
    context.sqlite
      .prepare(
        `SELECT iban_anchor_fixed AS fixed, iban_anchor AS anchor FROM sender WHERE id = ?`,
      )
      .get(newId),
  ).toEqual({ fixed: 1, anchor: null })
})

it('fixes no trusted account when deleting a later letter leaves the first one in place', async () => {
  const context = await startTrashApp()
  const accountA = 'DE89370400440532013000'
  const firstCase = context.newCase('Rechnung 1', 'Wasser Muster AG')
  const first = context.letter({
    sender: 'Wasser Muster AG',
    caseId: firstCase,
    letterDate: '2026-09-01',
    receivedAt: '2026-09-02 09:00:00',
  })
  context.payment({ caseId: firstCase, documentId: first.id, iban: accountA })
  const later = context.letter({
    sender: 'Wasser Muster AG',
    letterDate: '2026-11-01',
    receivedAt: '2026-11-02 09:00:00',
  })
  await context.send('POST', '/api/trash', { ids: [later.id] })
  await context.send('POST', '/api/trash/purge', {
    ids: [later.id],
    seenAt: seen,
  })
  // Still derived from the first letter: a corrected reading of it counts.
  expect(
    context.sqlite
      .prepare(
        `SELECT iban_anchor_fixed AS fixed, iban_anchor AS anchor FROM sender
         WHERE name = 'Wasser Muster AG'`,
      )
      .get(),
  ).toEqual({ fixed: 0, anchor: null })
})

it('shows no case title taken from a letter in the trash, and renames it when that letter is deleted', async () => {
  const context = await startTrashApp()
  const caseId = context.newCase(
    'Kündigung Schnabeltierversicherung',
    'Quokka Versand GmbH',
  )
  const naming = context.letter({ caseId })
  context.sqlite
    .prepare(
      `UPDATE document SET subject = 'Kündigung Schnabeltierversicherung' WHERE id = ?`,
    )
    .run(naming.id)
  const other = context.letter({ caseId })
  context.sqlite
    .prepare(`UPDATE document SET subject = 'Erinnerung Beitrag' WHERE id = ?`)
    .run(other.id)
  const title = async () =>
    (
      await json<{ case: { title: string } | null }>(
        context,
        `/api/documents/${other.id}`,
      )
    ).case?.title
  expect(await title()).toBe('Kündigung Schnabeltierversicherung')
  await context.send('POST', '/api/trash', { ids: [naming.id] })
  expect(await title()).toBe('Erinnerung Beitrag')
  await context.send('POST', '/api/trash/restore', { ids: [naming.id] })
  expect(await title()).toBe('Kündigung Schnabeltierversicherung')
  await context.send('POST', '/api/trash', { ids: [naming.id] })
  await context.send('POST', '/api/trash/purge', {
    ids: [naming.id],
    seenAt: seen,
  })
  expect(
    context.sqlite
      .prepare('SELECT title FROM "case" WHERE id = ?')
      .pluck()
      .get(caseId),
  ).toBe('Erinnerung Beitrag')
})

it("keeps a paid payment of a collector's letter the creditor's claim once the letter is in the trash", async () => {
  const context = await startTrashApp()
  const creditor = context.senderId('Gläubiger Wasser AG', 'user')
  const collectorCase = context.newCase('Forderung R-1', 'Quokka Inkasso GmbH')
  const collector = context.letter({
    sender: 'Quokka Inkasso GmbH',
    caseId: collectorCase,
    invoiceNumber: 'R-1',
    letterDate: '2026-10-01',
  })
  context.sqlite
    .prepare('UPDATE document SET creditor_id = ? WHERE id = ?')
    .run(creditor, collector.id)
  const paid = context.payment({
    caseId: collectorCase,
    documentId: collector.id,
    amountCents: 5000,
    status: 'bezahlt',
    paidAt: '2026-10-10',
    settledAt: '2026-10-10 10:00:00.000',
  })
  await context.send('POST', '/api/trash', { ids: [collector.id] })
  // A new invoice of the creditor itself with the same number.
  const newCase = context.newCase('Rechnung R-1', 'Gläubiger Wasser AG')
  const invoice = context.letter({
    sender: 'Gläubiger Wasser AG',
    caseId: newCase,
    invoiceNumber: 'R-1',
    letterDate: '2026-11-15',
  })
  const open = context.payment({
    caseId: newCase,
    documentId: invoice.id,
    amountCents: 5000,
  })
  const list = await json<{
    items: { id: number; duplicates: { paymentId: number }[] }[]
  }>(context, '/api/payments')
  expect(list.items).toEqual([
    expect.objectContaining({
      id: open,
      duplicates: [expect.objectContaining({ paymentId: paid })],
    }),
  ])
})

it('keeps showing a case the user made while its only letter is in the trash', async () => {
  const context = await startTrashApp()
  const userCase = context.newCase('Mein Vorgang Heizung', null, 'user')
  const letter = context.letter({ caseId: userCase })
  await context.send('POST', '/api/trash', { ids: [letter.id] })
  expect(
    (
      await json<{
        cases: { id: number; title: string; documentCount: number }[]
      }>(context, '/api/documents/filters')
    ).cases,
  ).toEqual([
    {
      id: userCase,
      title: 'Mein Vorgang Heizung',
      status: 'offen',
      documentCount: 0,
    },
  ])
})
