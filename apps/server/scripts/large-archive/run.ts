import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  aiSettingsSchema,
  analysisDelayMaxMinutes,
  credentialsSchema,
  documentDetailSchema,
  folderCreatedSchema,
  paymentDetailSchema,
  paymentListResponseSchema,
  paymentSettleResponseSchema,
  sessionResponseSchema,
  shelfStarterSchema,
} from '@postfuchs/shared'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { eq } from 'drizzle-orm'
import {
  extractionSchema,
  type Extraction,
} from '../../src/analysis/extraction-schema.js'
import {
  defaultModels,
  type Extractor,
  type ProviderFetch,
} from '../../src/analysis/provider.js'
import { createAnalysisWorker } from '../../src/analysis/queue.js'
import { normalizeSenderName } from '../../src/analysis/senders.js'
import { buildApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { openDatabase } from '../../src/database.js'
import { documents } from '../../src/db/schema.js'
import {
  originalArchivePath,
  resolveArchivePath,
} from '../../src/ingestion/archive.js'
import { Processor } from '../../src/ingestion/processor.js'
import { pdfTools } from '../../src/ingestion/tools.js'
import { createTextPdf } from './pdf.js'
import {
  addDays,
  createWorld,
  type Action,
  type WorldOptions,
} from './world.js'

export interface ArchiveOptions extends WorldOptions {
  ziel: string
  benutzer: string
  passwort: string
  onProgress?: (day: string, count: number) => void
}

export class ArchiveError extends Error {}

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const analysisRoute = '/api/settings/ai/analysis'
const delayMinutes = 60

export async function assertEmptyTarget(target: string) {
  try {
    if (
      !(await lstat(target)).isDirectory() ||
      (await readdir(target)).length > 0
    ) {
      throw new ArchiveError(
        'Das Ziel muss fehlen oder ein leeres Verzeichnis sein.',
      )
    }
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return
    throw error
  }
}

function validateOptions(options: ArchiveOptions) {
  for (const name of [
    'briefe',
    'absender',
    'jahre',
    'zahlungen',
    'vertraege',
    'seed',
  ] as const) {
    const value = options[name]
    const minimum =
      name === 'briefe' || name === 'absender' || name === 'jahre' ? 1 : 0
    if (
      !Number.isSafeInteger(value) ||
      value < minimum ||
      (name === 'seed' && value > 0xffffffff)
    )
      throw new ArchiveError(`Ungültiger Wert für --${name}.`)
  }
  const { bis, jahre, benutzer, passwort, ziel } = options
  const year = Number(bis.slice(0, 4))
  const date = new Date(bis)
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(bis) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== bis ||
    year - jahre < 1 ||
    year > 9996
  )
    throw new ArchiveError(
      'Für --bis und --jahre ist ein gültiger Zeitraum erforderlich.',
    )
  if (
    !credentialsSchema.safeParse({ username: benutzer, password: passwort })
      .success
  )
    throw new ArchiveError(
      'Der Benutzername oder die Länge des Passworts ist ungültig.',
    )
  if (ziel.trim() === '' || ziel.includes('\0'))
    throw new ArchiveError('Gib mit --ziel ein Verzeichnis an.')
}

export const noProviderNetwork: ProviderFetch = async () => {
  throw new ArchiveError(
    'Dieser Bestand verwendet vorbereitete Analyseergebnisse.',
  )
}

export function householdClient(app: FastifyInstance) {
  const cookies: Record<string, string> = {}
  let csrf: string | undefined
  let accountId: number | undefined
  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    status: number | undefined,
    payload?: InjectOptions['payload'],
  ) {
    const response = await app.inject({
      method,
      url,
      payload,
      cookies,
      headers: {
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
        ...(accountId === undefined ||
        ['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
          url,
        )
          ? {}
          : { 'x-postfuchs-account': String(accountId) }),
      },
    })
    if (status !== undefined && response.statusCode !== status)
      throw new ArchiveError(
        `${method} ${url}: HTTP ${response.statusCode} statt ${status}.`,
      )
    for (const cookie of response.cookies) {
      if (cookie.maxAge === 0) delete cookies[cookie.name]
      else cookies[cookie.name] = cookie.value
    }
    return response
  }
  async function session() {
    const data = sessionResponseSchema.parse(
      (await send('GET', '/api/auth/session', 200)).json<unknown>(),
    )
    csrf = data.csrfToken
    accountId = data.account?.id
    return data
  }
  return { send, session }
}

function actionHandler(
  send: ReturnType<typeof householdClient>['send'],
  ids: Map<string, number>,
) {
  const folders = new Map<string, number>()
  const documentId = (key: string) => ids.get(key)!
  const path = (key: string) => `/api/documents/${documentId(key)}`
  const detail = async (key: string) =>
    documentDetailSchema.parse(
      (await send('GET', path(key), 200)).json<unknown>(),
    )
  async function payment(key: string) {
    const letter = await detail(key)
    const item = letter.payments.find(
      (entry) => entry.documentId === letter.id && entry.status === 'offen',
    )
    if (!item)
      throw new ArchiveError(`Keine offene Zahlung für Brief ${letter.id}.`)
    return paymentDetailSchema.parse(
      (await send('GET', `/api/payments/${item.id}`, 200)).json<unknown>(),
    )
  }
  return async (action: Action, day: string) => {
    if (action.kind === 'folders') {
      for (const folder of action.folders) {
        const response = await send('POST', '/api/folders', 201, folder)
        folders.set(
          folder.name,
          folderCreatedSchema.parse(response.json<unknown>()).id,
        )
      }
      return
    }
    if (action.kind === 'settle') {
      const payments = []
      for (const letter of action.letters) payments.push(await payment(letter))
      const collective = payments.length > 1
      const total = payments.reduce((sum, item) => sum + item.amountCents, 0)
      const amountCents =
        action.adjustment === 'fee'
          ? total + 125
          : action.adjustment === 'rounding'
            ? Math.round(total / 100) * 100
            : total
      const note =
        action.adjustment === 'fee'
          ? 'Gemeinsam überwiesen, zuzüglich vereinbarter Gebühr.'
          : action.adjustment === 'rounding' && amountCents !== total
            ? 'Gemeinsam überwiesen und auf volle Euro gerundet.'
            : collective
              ? 'Gemeinsam überwiesen'
              : null
      const response = await send('POST', '/api/payments/settle', 200, {
        ids: payments.map(({ id }) => id),
        expected: payments.map(({ id, stamp }) => ({ id, stamp })),
        status: 'bezahlt',
        paidAt: day,
        note,
        ...(collective && {
          transfer: {
            amountCents,
            iban: payments[0]!.iban,
          },
        }),
      })
      if (
        collective &&
        !paymentSettleResponseSchema.parse(response.json<unknown>()).transferId
      )
        throw new ArchiveError('Die Sammelüberweisung fehlt.')
      return
    }
    const { letter } = action
    switch (action.kind) {
      case 'defer-payment': {
        const item = await payment(letter)
        await send('POST', '/api/payments/defer', 200, {
          ids: [item.id],
          until: addDays(day, 21),
          deadlineCleared: true,
          reason: 'Fristverlängerung telefonisch vereinbart.',
        })
        break
      }
      case 'undefer-payment': {
        const item = await payment(letter)
        if (item.deferral?.state !== 'zurueckgestellt')
          throw new ArchiveError(`Keine Zurückstellung für Zahlung ${item.id}.`)
        await send('POST', '/api/payments/undefer', 200, {
          ids: [item.id],
          deferredAt: item.deferral.deferredAt,
          undo: false,
        })
        break
      }
      case 'finish-task':
      case 'defer-task': {
        const item = (await detail(letter)).tasks.find(
          ({ source }) => source === 'ki',
        )
        if (!item)
          throw new ArchiveError(
            `Keine Aufgabe für Brief ${documentId(letter)}.`,
          )
        if (action.kind === 'finish-task') {
          await send('PUT', `/api/tasks/${item.id}/status`, 200, {
            status: 'erledigt',
            seen: { version: item.version },
          })
        } else {
          await send('POST', '/api/tasks/defer', 200, {
            ids: [item.id],
            until: addDays(day, 12),
            deadlineCleared: true,
            reason: 'Neuen Termin am Telefon vereinbart.',
          })
        }
        break
      }
      case 'trash':
        await send('POST', '/api/trash', 200, { ids: [documentId(letter)] })
        break
      case 'private':
        await send('POST', `${path(letter)}/private`, 200)
        break
      case 'tag':
        await send('POST', `${path(letter)}/tags`, 200, { name: 'Rückfrage' })
        break
      case 'note':
        await send('POST', '/api/notes', 201, {
          documentId: documentId(letter),
          kind: 'notiz',
          text: 'Belege bereitlegen und die Unterlagen noch einmal durchsehen.',
          followUp: { on: addDays(day, 7) },
        })
        break
      case 'file':
        await send('POST', `${path(letter)}/folders`, 200, {
          folderIds: [folders.get(action.folder)],
        })
        break
      case 'rule': {
        const senderId = (await detail(letter)).sender?.id
        if (!senderId)
          throw new ArchiveError(
            `Kein Absender für Brief ${documentId(letter)}.`,
          )
        await send('POST', '/api/filing-rules', 201, {
          condition: { senderId },
          folderId: folders.get(action.folder),
        })
        break
      }
      case 'case': {
        let caseId = (await detail(action.related)).case?.id
        if (!caseId) {
          const response = await send(
            'PUT',
            `${path(action.related)}/case`,
            200,
            { title: 'Rückfragen zu laufenden Unterlagen' },
          )
          caseId = documentDetailSchema.parse(response.json<unknown>()).case?.id
        }
        if (!caseId)
          throw new ArchiveError(
            `Kein Vorgang für Brief ${documentId(action.related)}.`,
          )
        await send('PUT', `${path(letter)}/case`, 200, { caseId })
        break
      }
      case 'contract': {
        const id = (await detail(letter)).contracts[0]?.id
        if (!id)
          throw new ArchiveError(
            `Kein Vertrag für Brief ${documentId(letter)}.`,
          )
        await send(
          'PATCH',
          `/api/contracts/${id}`,
          200,
          action.end
            ? {
                endedOn: day,
                notes: 'Bestätigung der Kündigung liegt vor.',
              }
            : {
                notes:
                  'Die Bestätigung und die Tarifübersicht liegen gemeinsam in der Ablage.',
              },
        )
        break
      }
    }
  }
}

async function folderBytes(directory: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) total += await folderBytes(path)
    else if (entry.isFile()) total += (await stat(path)).size
  }
  return total
}

export async function generateLargeArchive(options: ArchiveOptions) {
  const started = performance.now()
  validateOptions(options)
  const target = resolve(options.ziel)
  await assertEmptyTarget(target)

  const world = createWorld(options)
  const senders = new Set<string>()
  let payments = 0
  let contracts = 0
  for (const { letters } of world.days) {
    for (const { extraction } of letters) {
      if (extraction?.sender_name) {
        const name = normalizeSenderName(extraction.sender_name)
        if (name) senders.add(name)
      }
      if (extraction?.payment) payments++
      if (extraction?.contract) contracts++
    }
  }
  for (const [option, count, singular, plural] of [
    ['zahlungen', payments, 'Zahlung', 'Zahlungen'],
    ['vertraege', contracts, 'Vertrag', 'Verträge'],
    ['absender', senders.size, 'Absender', 'Absender'],
  ] as const) {
    if (count < options[option]) {
      const letters =
        options.briefe === 1 ? '1 Brief' : `${options.briefe} Briefen`
      const verb = count === 1 ? 'lässt' : 'lassen'
      const item = count === 1 ? singular : plural
      throw new ArchiveError(
        `Mit ${letters} ${verb} sich höchstens ${count} ${item} erzeugen (verlangt: ${options[option]}). Erhöhe --briefe oder senke --${option}.`,
      )
    }
  }

  for (const program of ['pdfinfo', 'pdftotext', 'pdftoppm']) {
    if (
      spawnSync(program, ['-v'], { stdio: 'ignore', timeout: 10_000 })
        .status !== 0
    )
      throw new ArchiveError(
        `Das Hilfsprogramm ${program} ist nicht verfügbar.`,
      )
  }

  await mkdir(target, { recursive: true, mode: 0o700 })
  try {
    await assertEmptyTarget(target)
    const result = await populateArchive(options, target, world)
    return { ...result, laufzeitMs: performance.now() - started }
  } catch (error) {
    const reason =
      error instanceof ArchiveError
        ? error.message
        : 'Der Bestand konnte nicht vollständig erzeugt werden.'
    throw new ArchiveError(
      `${reason} Der Zielordner ist unvollständig; lösche ihn, bevor du es erneut versuchst.`,
      { cause: error },
    )
  }
}

async function populateArchive(
  options: ArchiveOptions,
  target: string,
  world: ReturnType<typeof createWorld>,
) {
  const directories = ['scan', 'scan-privat', 'archiv', 'db'].map((name) =>
    join(target, name),
  )
  for (const directory of directories) await mkdir(directory, { mode: 0o700 })
  const setupCode = randomBytes(32).toString('hex')
  const [scanDir, scanPrivateDir, archiveDir, dataDir] = directories
  const config = loadConfig({
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    POSTFUCHS_SCAN_DIR: scanDir,
    POSTFUCHS_SCAN_PRIVATE_DIR: scanPrivateDir,
    POSTFUCHS_ARCHIVE_DIR: archiveDir,
    POSTFUCHS_DATA_DIR: dataDir,
    POSTFUCHS_SETUP_CODE: setupCode,
  })
  let clock = new Date(`${world.start}T08:00:00Z`)
  const now = () => clock
  // Only API routes are used. The existing empty scan folder also works
  // when the web frontend has not been built.
  const app = buildApp(config, undefined, {
    now,
    webRoot: config.scanDir,
    analysis: { start: false, fetch: noProviderNetwork },
  })
  const { send, session } = householdClient(app)
  let policyOn = false
  let counts
  try {
    await session()
    await send('POST', '/api/auth/setup', 200, {
      username: options.benutzer,
      password: options.passwort,
      setupCode,
    })
    if (!(await session()).account)
      throw new ArchiveError('Die Anmeldung für den Bestand fehlt.')
    const starter = shelfStarterSchema.parse(
      (await send('GET', '/api/shelf/starter', 200)).json<unknown>(),
    )
    await send('POST', '/api/shelf/set-up', 204, {
      folders: starter.starter.map((folder) => ({ ...folder, aiFiling: true })),
    })
    await send('PATCH', analysisRoute, 200, { automatic: true, delayMinutes })
    policyOn = true

    const database = openDatabase(config.dataDir)
    const { db, sqlite } = database
    const extractions = new Map<string, Extraction>()
    const extractor: Extractor = {
      provider: 'anthropic',
      model: defaultModels.anthropic,
      fingerprint: 'large-archive',
      async extract(pdf, _signal, folders) {
        const hash = digest(pdf)
        const result = extractions.get(hash)
        if (!result || (result.folder && !folders?.includes(result.folder)))
          throw new ArchiveError(
            'Für das PDF fehlt ein passendes Analyseergebnis.',
          )
        return {
          result,
          usage: {
            model: this.model,
            stopReason: 'end_turn',
            usagePartial: false,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            inputTokens: 2_500 + (parseInt(hash.slice(0, 4), 16) % 6_501),
            outputTokens: 400 + (parseInt(hash.slice(4, 8), 16) % 801),
          },
        }
      },
    }
    const worker = createAnalysisWorker({
      db,
      config,
      getExtractor: () => extractor,
      logger: app.log,
      now,
    })

    try {
      const staging = await resolveArchivePath(config.archiveDir, '.staging')
      await mkdir(staging, { mode: 0o700 })
      const processor = new Processor(
        db,
        config.archiveDir,
        {
          ...pdfTools,
          async recognize(input, output) {
            await copyFile(input, output, constants.COPYFILE_EXCL)
          },
        },
        app.log,
        0,
        0,
      )
      const signal = new AbortController().signal
      const ids = new Map<string, number>()
      const handleAction = actionHandler(send, ids)
      const byDay = new Map(world.days.map((day) => [day.date, day]))
      let quarter = ''
      for (let day = world.start; day <= options.bis; day = addDays(day, 1)) {
        const nextQuarter = `${day.slice(0, 4)}-${Math.ceil(Number(day.slice(5, 7)) / 3)}`
        if (quarter && quarter !== nextQuarter)
          options.onProgress?.(addDays(day, -1), ids.size)
        quarter = nextQuarter
        clock = new Date(`${day}T08:00:00Z`)
        if (day === world.tail) {
          await send('PATCH', analysisRoute, 200, {
            delayMinutes: analysisDelayMaxMinutes,
          })
        }
        const events = byDay.get(day)
        const letters = events?.letters ?? []
        for (const letter of letters) {
          const pdf = createTextPdf(letter.pages)
          const sha256 = digest(pdf)
          const originalPath = originalArchivePath(sha256, clock, 'pdf')
          const path = await resolveArchivePath(config.archiveDir, originalPath)
          await mkdir(dirname(path), { recursive: true, mode: 0o700 })
          await writeFile(path, pdf, { mode: 0o600, flag: 'wx' })
          const { id } = db
            .insert(documents)
            .values({
              sha256,
              source: letter.source,
              legacy: false,
              originalFileName: `${letter.key}.pdf`,
              originalPath,
              receivedAt: clock.toISOString().slice(0, 19).replace('T', ' '),
              ocrStatus: 'pending',
            })
            .returning({ id: documents.id })
            .get()
          ids.set(letter.key, id)
          if (letter.extraction)
            extractions.set(sha256, extractionSchema.parse(letter.extraction))
        }

        if (letters.length > 0) {
          while (await processor.processNext(staging, signal)) {
            // The processor claims one letter per call.
          }
        }
        clock = new Date(clock.getTime() + (delayMinutes + 1) * 60_000)
        while (await worker.runOnce()) {
          // A run can stop after a failed letter. Check all results below.
        }
        for (const letter of letters) {
          const id = ids.get(letter.key)!
          const result = db
            .select({
              ocr: documents.ocrStatus,
              analysis: documents.analysisStatus,
              ocrError: documents.processingError,
              analysisError: documents.analysisErrorCode,
            })
            .from(documents)
            .where(eq(documents.id, id))
            .get()!
          if (result.ocr !== 'complete')
            throw new ArchiveError(
              `Texterkennung für Brief ${id}: ${result.ocrError ?? result.ocr}.`,
            )
          const expected = letter.extraction
            ? 'complete'
            : letter.source === 'privat'
              ? 'skipped'
              : 'pending'
          if (result.analysis !== expected)
            throw new ArchiveError(
              `Analyse für Brief ${id}: ${result.analysisError ?? result.analysis}.`,
            )
        }
        extractions.clear()

        clock = new Date(`${day}T18:00:00Z`)
        for (const action of events?.actions ?? [])
          await handleAction(action, day)
      }
      options.onProgress?.(options.bis, ids.size)
      await send('PATCH', analysisRoute, 200, { automatic: false })
      policyOn = false
      const settings = aiSettingsSchema.parse(
        (await send('GET', '/api/settings/ai', 200)).json<unknown>(),
      )
      if (
        settings.analysis.automatic ||
        settings.analysisReady ||
        Object.values(settings.providers).some(
          ({ keySource }) => keySource !== null,
        )
      )
        throw new ArchiveError('Die Analyse-Einstellungen sind ungültig.')

      const paymentSummary = paymentListResponseSchema.parse(
        (await send('GET', '/api/payments', 200)).json<unknown>(),
      ).summary
      const count = (query: string) =>
        sqlite.prepare<[], number>(query).pluck().get()!
      counts = {
        aktiv: count('SELECT count(*) FROM document WHERE deleted_at IS NULL'),
        papierkorb: count(
          'SELECT count(*) FROM document WHERE deleted_at IS NOT NULL',
        ),
        privat: count(
          "SELECT count(*) FROM document WHERE source = 'privat' AND deleted_at IS NULL",
        ),
        ohneAnalyse: count(
          "SELECT count(*) FROM document WHERE source = 'scan' AND analysis_status = 'pending' AND deleted_at IS NULL",
        ),
        absender: count('SELECT count(*) FROM sender'),
        vorgaenge: count('SELECT count(*) FROM "case"'),
        offen: paymentSummary.openCount,
        bezahlt: count("SELECT count(*) FROM payment WHERE status = 'bezahlt'"),
        zurueckgestellt: paymentSummary.deferredCount,
        sammelueberweisungen: count('SELECT count(*) FROM transfer'),
        vertraege: count('SELECT count(*) FROM contract'),
        aufgaben: count('SELECT count(*) FROM task'),
        ordner: count(
          'SELECT count(*) FROM tag WHERE shelf_position IS NOT NULL',
        ),
        regeln: count('SELECT count(*) FROM filing_rule'),
      }
    } finally {
      try {
        await worker.stop()
      } finally {
        sqlite.close()
      }
    }
    await send('POST', '/api/auth/logout', 204)
  } finally {
    try {
      if (policyOn)
        await send('PATCH', analysisRoute, 200, { automatic: false })
    } finally {
      await app.close()
    }
  }

  await writeFile(
    join(config.dataDir, 'bestand.json'),
    `${JSON.stringify({ bis: options.bis })}\n`,
    { mode: 0o600, flag: 'wx' },
  )
  return {
    ...counts,
    archivBytes: await folderBytes(config.archiveDir),
    dbBytes: await folderBytes(config.dataDir),
  }
}
