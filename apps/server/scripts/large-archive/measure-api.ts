import type Database from 'better-sqlite3'
import { documentListResponseSchema, shelfSchema } from '@postfuchs/shared'
import type { profileStatements } from './measure-sql.js'
import type { householdClient } from './run.js'

type Profiler = ReturnType<typeof profileStatements>
type Send = ReturnType<typeof householdClient>['send']

function url(path: string, params: Record<string, string | number>) {
  return `${path}?${new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  )}`
}

const listPaths = [
  'items',
  'tasks',
  'deferredTasks',
  'deferred',
  'agenda',
  'crossedHints',
  'senders',
  'tags',
  'years',
  'cases',
  'folders',
  'starter',
  'fromTags',
  'case.documents',
  'removedFolders',
  'documents',
  'contracts',
  'payments',
  'openPayments',
  'possibleTransfers',
  'onBehalfLetters',
  'entries',
  'letters',
  'history.entries',
  'history.transfers',
  'history.yearTotals',
  'suggestions',
  'volumes',
  'months',
  'problems',
]

function counts(body: unknown) {
  if (Array.isArray(body)) return { items: body.length }
  return Object.fromEntries(
    listPaths.flatMap((path) => {
      const value = path
        .split('.')
        .reduce<unknown>(
          (object, key) =>
            object && typeof object === 'object'
              ? (object as Record<string, unknown>)[key]
              : undefined,
          body,
        )
      return Array.isArray(value) ? [[path, value.length]] : []
    }),
  )
}

function statistics(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return {
    medianMs: (sorted[middle]! + sorted[Math.ceil(sorted.length / 2) - 1]!) / 2,
    minMs: sorted[0]!,
    maxMs: sorted.at(-1)!,
  }
}

export function selectExamples(sqlite: Database.Database) {
  const number = (sql: string) => sqlite.prepare<[], number>(sql).pluck().get()
  const sender = number(`
    SELECT sender_id FROM document
    WHERE sender_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY sender_id ORDER BY count(*) DESC, sender_id LIMIT 1
  `)
  const openPayment = sqlite
    .prepare<[], { id: number; sender: number }>(
      `
    WITH by_sender AS (
      SELECT p.id, p.status, d.sender_id AS sender,
        count(*) OVER (PARTITION BY d.sender_id) AS payments
      FROM payment p JOIN document d ON d.id = p.document_id
      WHERE d.deleted_at IS NULL AND d.sender_id IS NOT NULL
    )
    SELECT id, sender FROM by_sender WHERE status = 'offen'
    ORDER BY payments DESC, sender, id LIMIT 1
  `,
    )
    .get()
  const collection = sqlite
    .prepare<[], { transfer: number; payment: number }>(
      `
    SELECT transfer_id AS transfer, min(id) AS payment FROM payment
    WHERE transfer_id IS NOT NULL AND status = 'bezahlt'
    GROUP BY transfer_id HAVING count(*) > 1
    ORDER BY count(*) DESC, transfer_id LIMIT 1
  `,
    )
    .get()
  const longest = sqlite
    .prepare<[], { document: number; caseId: number }>(
      `
    SELECT min(id) AS document, case_id AS caseId FROM document
    WHERE case_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY case_id ORDER BY count(*) DESC, case_id LIMIT 1
  `,
    )
    .get()
  // The anchor is the first generated letter. Small archives can use the same
  // file name for another letter, so also check the invoice format.
  const anchor = sqlite
    .prepare<[], { id: number; invoiceNumber: string }>(
      `
    SELECT id, invoice_number AS invoiceNumber FROM document
    WHERE original_file_name = 'B-000001.pdf' AND deleted_at IS NULL
      AND invoice_number GLOB 'SL-[0-9][0-9][0-9][0-9]-0417'
    ORDER BY id LIMIT 1
  `,
    )
    .get()
  const contract = number('SELECT min(id) FROM contract') ?? undefined
  return { sender, openPayment, collection, longest, anchor, contract }
}

export async function measureApi(
  send: Send,
  sqlite: Database.Database,
  day: string,
  repetitions: number,
  profiler?: Profiler,
) {
  const { sender, openPayment, collection, longest, anchor, contract } =
    selectExamples(sqlite)
  const documents = '/api/documents'
  const payments = '/api/payments'
  const unavailable: { name: string; reason: string }[] = []
  const requests: Awaited<ReturnType<typeof measure>>['entry'][] = []

  async function measure(name: string, route: string) {
    const warmup = await send('GET', route, undefined)
    const samples = []
    let result = warmup
    for (let repetition = 1; repetition <= repetitions; repetition++) {
      const run = async () => {
        const started = performance.now()
        const response = await send('GET', route, undefined)
        return { response, ms: performance.now() - started }
      }
      const capture = await (profiler?.capture(name, repetition, run) ??
        run().then((result) => ({ result, statements: undefined })))
      const { response, ms } = capture.result
      samples.push({
        ms,
        status: response.statusCode,
        bytes: response.rawPayload.length,
        statements: capture.statements,
      })
      result = response
    }
    const body = result.statusCode === 200 ? result.json<unknown>() : undefined
    const entry = {
      name,
      route,
      warmupStatus: warmup.statusCode,
      status: result.statusCode,
      ...statistics(samples.map(({ ms }) => ms)),
      bytes: result.rawPayload.length,
      counts: counts(body),
      samples,
    }
    return { entry, body }
  }

  async function add(name: string, route: string | undefined, reason?: string) {
    if (!route) {
      unavailable.push({ name, reason: reason! })
      return
    }
    const { entry, body } = await measure(name, route)
    requests.push(entry)
    return body
  }

  await add('Zahlungen und Aufgaben: offen', payments)
  await add('Zahlungen: erledigt', url(payments, { ansicht: 'erledigt' }))
  await add(
    'Zahlungen: Absender',
    openPayment && url(payments, { absender: openPayment.sender }),
    'Kein Absender mit offener Zahlung vorhanden.',
  )
  await add(
    'Zahlungen: Zeitraum',
    url(payments, { von: `${day.slice(0, 4)}-01-01`, bis: day }),
  )
  await add(
    'Zahlungen: erledigt mit Filtern',
    openPayment &&
      url(payments, {
        ansicht: 'erledigt',
        absender: openPayment.sender,
        von: `${day.slice(0, 4)}-01-01`,
        bis: day,
      }),
    'Kein Absender mit offener Zahlung vorhanden.',
  )
  for (const sortierung of ['frist-ab', 'briefdatum-ab', 'briefdatum-auf'])
    await add(
      `Zahlungen: Sortierung ${sortierung}`,
      url(payments, { sortierung }),
    )
  await add('Zurückstellen: Auswahl', '/api/payments/defer-choices')
  await add(
    'Aufgaben: Briefe mit offenen Aufgaben',
    url(documents, { aufgabe: 'offen' }),
  )

  await add('Sitzung', '/api/auth/session')
  await add('KI-Einstellungen', '/api/settings/ai')
  await add('Eingang', '/api/ingestion')
  await add('Speicher', '/api/storage')
  await add('Sicherungsstatus', '/api/backup')
  await add('Kalenderstatus', '/api/calendar')
  await add('Systemstatus', '/api/status')

  const shelf = shelfSchema.safeParse(await add('Regal', '/api/folders')).data
  await add('Regal: Vorschläge', '/api/shelf/starter')
  const folder = shelf?.folders.sort(
    (a, b) => b.letterCount - a.letterCount || a.id - b.id,
  )[0]
  const year = shelf?.all.years.sort(
    (a, b) => b.letterCount - a.letterCount || b.year.localeCompare(a.year),
  )[0]?.year

  await add('Ablage: Eingangskorb', url(documents, { ordner: 'ohne' }))
  const firstPage = documentListResponseSchema.safeParse(
    await add('Ablage: Seite 1', documents),
  ).data
  // A page past the end falls back to the last one, so small archives
  // still measure a full request here.
  for (const page of [2, 3])
    await add(`Ablage: Seite ${page}`, url(documents, { seite: page }))
  // Late pages skip many rows; the last one is the slowest.
  await add(
    'Ablage: letzte Seite',
    firstPage && url(documents, { seite: firstPage.pageCount }),
    'Die erste Seite der Ablage fehlt.',
  )
  await add(
    'Ablage: größter Ordner',
    folder && url(documents, { ordner: folder.id }),
    'Kein Ordner vorhanden.',
  )
  await add(
    'Ablage: Jahr',
    year && url(documents, { jahr: year }),
    'Kein Jahr vorhanden.',
  )
  await add(
    'Ablage: häufigster Absender',
    sender ? url(documents, { absender: sender }) : undefined,
    'Kein Absender vorhanden.',
  )
  for (const [label, q] of [
    ['häufiges Wort', 'Rechnung'],
    ['seltenes Wort', 'Lindenbrück'],
    ['zwei Wörter', 'Jahresabrechnung Strom'],
  ] as const) {
    await add(`Suche: ${label}`, url(documents, { q }))
  }
  const noAnchor = 'Kein aktiver Ankerbrief vorhanden.'
  await add(
    'Suche: Rechnungsnummer',
    anchor && url(documents, { q: anchor.invoiceNumber }),
    noAnchor,
  )
  await add('Ablage: Absendersuche', url('/api/senders', { q: 'Lindenbrück' }))
  await add('Ablage: Filter', `${documents}/filters`)
  await add('Ablage: Vorgangsauswahl', `${documents}/case-choices`)

  await add('Absenderliste', '/api/senders')
  await add(
    'Häufigster Absender',
    sender ? `/api/senders/${sender}` : undefined,
    'Kein Absender vorhanden.',
  )
  await add('Vertragsliste', '/api/contracts')
  await add(
    'Vertrag',
    contract ? `/api/contracts/${contract}` : undefined,
    'Kein Vertrag vorhanden.',
  )
  await add(
    'Brief im längsten Vorgang',
    longest && `${documents}/${longest.document}`,
    'Kein Vorgang vorhanden.',
  )
  await add(
    'Briefverlauf',
    longest && `${documents}/${longest.document}/history`,
    'Kein Vorgang vorhanden.',
  )
  await add(
    'Vorgangsverlauf',
    longest && `/api/cases/${longest.caseId}/history`,
    'Kein Vorgang vorhanden.',
  )
  await add('Ankerbrief', anchor && `${documents}/${anchor.id}`, noAnchor)
  await add(
    'Ankerbrief: Verlauf',
    anchor && `${documents}/${anchor.id}/history`,
    noAnchor,
  )
  await add(
    'Offene Zahlung',
    openPayment && `${payments}/${openPayment.id}`,
    'Keine offene Zahlung mit Absender vorhanden.',
  )
  await add(
    'Zahlungsverlauf',
    openPayment && `${payments}/${openPayment.id}/history`,
    'Keine offene Zahlung mit Absender vorhanden.',
  )
  await add(
    'Zahlung in Sammelüberweisung',
    collection && `${payments}/${collection.payment}`,
    'Keine Sammelüberweisung vorhanden.',
  )
  await add(
    'Sammelüberweisung',
    collection && `/api/transfers/${collection.transfer}`,
    'Keine Sammelüberweisung vorhanden.',
  )
  await add('Papierkorb', '/api/trash')
  await add('KI-Kosten', '/api/settings/ai/costs')
  return { requests, unavailable }
}
