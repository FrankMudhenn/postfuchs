import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, freemem, loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import Database from 'better-sqlite3'
import type { FastifyInstance } from 'fastify'
import { createAnalysisWorker } from '../../src/analysis/queue.js'
import { buildApp } from '../../src/app.js'
import { loadConfig, type Config } from '../../src/config.js'
import { migrateDatabase, openDatabase } from '../../src/database.js'
import { errorCode } from '../../src/ingestion/errors.js'
import { prepareHandover } from '../../src/ingestion/handover.js'
import { Scanner } from '../../src/ingestion/scanner.js'
import { resetPassword } from '../../src/reset-password.js'
import { measureArchive } from '../../src/storage/space.js'
import { sweepTrash } from '../../src/trash/trash.js'
import { measureApi } from './measure-api.js'
import {
  archiveMeasurementPaths,
  disableOutgoingServices,
  findArchiveUsername,
  prepareArchiveCopy,
  withMeasurementSignals,
} from './measure-copy.js'
import { measureBackup } from './measure-backup.js'
import { profileStatements } from './measure-sql.js'
import { ArchiveError, householdClient, noProviderNetwork } from './run.js'

const parts = ['api', 'plaene', 'start', 'takt', 'sicherung'] as const
type Part = (typeof parts)[number]
type MeasureOptions = {
  bestand: string
  bericht: string
  wiederholungen?: number
  teile?: readonly Part[]
}

async function timed<T>(run: () => T | Promise<T>) {
  const started = performance.now()
  const value = await run()
  return { ms: performance.now() - started, value }
}

async function measureTicks(
  config: Config,
  app: FastifyInstance,
  now: () => Date,
  work: string,
  signal: AbortSignal,
) {
  const database = openDatabase(config.dataDir)
  const { db, sqlite } = database
  try {
    const waiting = sqlite
      .prepare<[], number>(
        `
      SELECT count(*) FROM document WHERE source = 'scan' AND deleted_at IS NULL
        AND ocr_status = 'complete' AND analysis_status = 'pending'
    `,
      )
      .pluck()
      .get()!
    // The generator disables automatic analysis. Make its waiting letters
    // eligible for the measured tick, while the worker has no extractor.
    sqlite
      .prepare(
        'UPDATE ai_settings SET analysis_automatic = 1, analysis_delay_minutes = 0',
      )
      .run()
    const worker = createAnalysisWorker({
      db,
      config,
      getExtractor: () => undefined,
      logger: app.log,
      now,
    })
    let analysis
    try {
      analysis = await timed(worker.runOnce)
    } finally {
      await worker.stop()
    }

    signal.throwIfAborted()
    const inbox = join(work, 'leer-scan')
    const privateInbox = join(work, 'leer-scan-privat')
    const staging = join(work, 'leer-staging')
    for (const dir of [inbox, privateInbox, staging])
      await mkdir(dir, { mode: 0o700 })
    const problems = prepareHandover([
      { variable: 'POSTFUCHS_SCAN_DIR', path: inbox },
      { variable: 'POSTFUCHS_SCAN_PRIVATE_DIR', path: privateInbox },
    ])
    if (problems.length)
      throw new ArchiveError(
        'Der leere Eingang konnte nicht vorbereitet werden.',
      )
    const scanner = new Scanner(
      db,
      config.archiveDir,
      app.log,
      10_000,
      10 * 60_000,
      60_000,
      [inbox, privateInbox, config.archiveDir, config.dataDir],
      () => performance.now(),
      now,
    )
    const ingestion = await timed(async () => [
      await scanner.poll(inbox, 'scan', staging, signal),
      await scanner.poll(privateInbox, 'privat', staging, signal),
    ])
    signal.throwIfAborted()
    if (ingestion.value.some((read) => !read))
      throw new ArchiveError(
        'Der leere Eingang konnte nicht vollständig gelesen werden.',
      )

    const archive = await timed(() => measureArchive(config.archiveDir))
    signal.throwIfAborted()
    const trash = await timed(() =>
      sweepTrash(database, config.archiveDir, now(), app.log),
    )
    signal.throwIfAborted()
    const { nextAttemptAt } = app.backupService.status()
    const backup =
      nextAttemptAt === null || Date.parse(nextAttemptAt) > now().getTime()
        ? { ms: (await timed(app.backupService.tick)).ms, nextAttemptAt }
        : { reason: 'Es ist bereits eine Sicherung fällig.' }

    return {
      analysis: { ms: analysis.ms, waiting, processed: analysis.value },
      ingestion: {
        ms: ingestion.ms,
        foldersRead: ingestion.value.length,
        note: 'Scanner.poll für beide leeren Eingänge. Die vollständige Eingangsrunde ist innerhalb von startIngestion gekapselt.',
      },
      archive: {
        ms: archive.ms,
        months: archive.value.length,
        bytes: archive.value.reduce((sum, month) => sum + month.bytes, 0),
      },
      trash: { ms: trash.ms, purged: trash.value },
      backup,
    }
  } finally {
    sqlite.close()
  }
}

const system = () => ({ load: loadavg(), freeMemoryBytes: freemem() })

export async function measureLargeArchive(
  options: MeasureOptions,
  signal = new AbortController().signal,
) {
  const { wiederholungen = 7, teile = parts } = options
  if (!Number.isSafeInteger(wiederholungen) || wiederholungen < 1)
    throw new ArchiveError(
      'Gib mit --wiederholungen eine positive ganze Zahl an.',
    )
  if (teile.length === 0 || teile.some((part) => !parts.includes(part)))
    throw new ArchiveError(
      'Für --teile sind api,plaene,start,takt,sicherung möglich.',
    )

  const { source, temp, reportPath } = await archiveMeasurementPaths(
    options.bestand,
    options.bericht,
  )
  signal.throwIfAborted()
  const begin = system()
  const work = await mkdtemp(join(temp, 'postfuchs-messung-'))
  let stage = 'Arbeitskopie'
  try {
    const {
      copyMs,
      backupDir,
      databasePath: path,
      directories,
    } = await prepareArchiveCopy(source, work, signal)
    signal.throwIfAborted()
    const config = loadConfig({
      NODE_ENV: 'production',
      LOG_LEVEL: 'silent',
      POSTFUCHS_SFTP_PORT: 'aus',
      ...directories,
    })

    stage = 'Datenbank und Anmeldung'
    disableOutgoingServices(path)
    const sqlite = new Database(path, { readonly: true, fileMustExist: true })
    let day: string
    let daySource: 'bestand.json' | 'latestDocumentEvent'
    let username: string | undefined
    try {
      const manifest = await readFile(
        join(config.dataDir, 'bestand.json'),
        'utf8',
      ).catch((error: unknown) => {
        if (errorCode(error) === 'ENOENT') return undefined
        throw error
      })
      daySource =
        manifest === undefined ? 'latestDocumentEvent' : 'bestand.json'
      // Older generated archives have no manifest. The generator normally
      // moves a letter into the trash on the end day, even without arrivals.
      const endDay: unknown =
        manifest === undefined
          ? sqlite
              .prepare<[], string>(
                `
          SELECT max(substr(ts, 1, 10)) FROM (
            SELECT max(received_at) AS ts FROM document
            UNION ALL SELECT max(deleted_at) FROM document
          )
        `,
              )
              .pluck()
              .get()
          : (JSON.parse(manifest) as { bis?: unknown } | null)?.bis
      if (
        typeof endDay !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/u.test(endDay) ||
        !Number.isFinite(Date.parse(endDay)) ||
        new Date(endDay).toISOString().slice(0, 10) !== endDay
      )
        throw new ArchiveError('Der Endtag des erzeugten Bestands fehlt.')
      day = endDay
      username = findArchiveUsername(sqlite)
    } finally {
      sqlite.close()
    }

    const now = () => new Date(`${day}T18:00:00Z`)
    const backupDevice = (await stat(backupDir)).dev
    const folderOnOtherDrive =
      (await stat(config.dataDir)).dev !== backupDevice &&
      (await stat(config.archiveDir)).dev !== backupDevice
    const profiler = teile.includes('plaene') ? profileStatements() : undefined
    const build = () => {
      signal.throwIfAborted()
      return buildApp(config, undefined, {
        now,
        webRoot: config.scanDir,
        analysis: { start: false, fetch: noProviderNetwork },
        backup: { folderOnOtherDrive, tickMs: 0 },
        calendar: { tickMs: 0 },
      })
    }
    try {
      stage = 'Start'
      let start
      if (teile.includes('start')) {
        const buildAppMs = []
        for (let run = 0; run < 3; run++) {
          const started = performance.now()
          const app = build()
          try {
            await app.ready()
            buildAppMs.push(performance.now() - started)
          } finally {
            await app.close()
          }
        }
        signal.throwIfAborted()
        // Use a real empty file to include the cost of writing migrations.
        const migrationDb = new Database(join(work, 'migration.sqlite'))
        let migrationMs
        try {
          migrationMs = (await timed(() => migrateDatabase(migrationDb))).ms
        } finally {
          migrationDb.close()
        }
        start = { buildAppMs, migrationMs }
      }

      stage = 'Datenbank und Anmeldung'
      signal.throwIfAborted()
      const metadata = new Database(path, {
        readonly: true,
        fileMustExist: true,
      })
      const database = {
        bytes: (await stat(path)).size,
        pageCount: Number(metadata.pragma('page_count', { simple: true })),
        freelistCount: Number(
          metadata.pragma('freelist_count', { simple: true }),
        ),
      }
      metadata.close()
      let api
      let plans
      let backup
      let ticks
      const measuresApi = teile.includes('api') || teile.includes('plaene')
      const measuresBackup = teile.includes('sicherung')
      if (measuresApi || measuresBackup || teile.includes('takt')) {
        if (!username)
          throw new ArchiveError('Im Bestand gibt es kein aktives Konto.')
        const password =
          measuresApi || measuresBackup
            ? await resetPassword(config, username)
            : undefined
        const app = build()
        try {
          await app.ready()
          signal.throwIfAborted()
          const client = householdClient(app)
          const send: typeof client.send = (...args) => {
            signal.throwIfAborted()
            return client.send(...args)
          }
          const { session } = client
          if (password !== undefined) {
            await session()
            await send('POST', '/api/auth/login', 200, { username, password })
            if (!(await session()).account)
              throw new ArchiveError(
                'Die Anmeldung in der Arbeitskopie ist fehlgeschlagen.',
              )
          }

          const reader = new Database(path, {
            readonly: true,
            fileMustExist: true,
          })
          try {
            stage = 'API'
            if (measuresApi)
              api = await measureApi(
                send,
                reader,
                day,
                wiederholungen,
                profiler,
              )
            stage = 'SQL-Pläne'
            plans = profiler?.explain(path)
            stage = 'Sicherung'
            if (measuresBackup)
              backup = await measureBackup(
                send,
                reader,
                backupDir,
                work,
                folderOnOtherDrive,
                signal,
              )
          } finally {
            reader.close()
          }
          stage = 'Takt'
          signal.throwIfAborted()
          if (teile.includes('takt'))
            ticks = await measureTicks(config, app, now, work, signal)
        } finally {
          await app.close()
        }
      }
      signal.throwIfAborted()
      const report = {
        day,
        daySource,
        parts: teile,
        repetitions: wiederholungen,
        copyMs,
        environment: {
          node: process.version,
          cpus: cpus().length,
          begin,
          end: system(),
        },
        database,
        api,
        plans,
        start,
        ticks,
        backup,
      }
      stage = 'Bericht'
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600,
      })
      return report
    } finally {
      profiler?.restore()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ArchiveError) throw error
    throw new ArchiveError(
      `${stage}: Messung fehlgeschlagen (${errorCode(error)}).`,
      { cause: error },
    )
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

function printSummary(report: Awaited<ReturnType<typeof measureLargeArchive>>) {
  const rows: [string, number][] = [['Arbeitskopie', report.copyMs]]
  if (report.start) {
    const median = [...report.start.buildAppMs].sort((a, b) => a - b)[1]!
    rows.push(
      ['Start (Median aus 3 Läufen)', median],
      ['Frische Migration', report.start.migrationMs],
    )
  }
  const slowest = [...(report.api?.requests ?? [])]
    .sort((a, b) => b.medianMs - a.medianMs)
    .slice(0, 5)
  for (const { name, medianMs } of slowest) rows.push([name, medianMs])
  const ticks = report.ticks
  if (ticks) {
    rows.push(
      ['Analyse-Warteschlange', ticks.analysis.ms],
      ['Leerer Eingang', ticks.ingestion.ms],
      ['Platzmessung', ticks.archive.ms],
      ['Papierkorb-Durchgang', ticks.trash.ms],
    )
    if (ticks.backup.ms !== undefined)
      rows.push(['Sicherungs-Takt', ticks.backup.ms])
  }
  if (report.backup) {
    for (const run of report.backup.runs)
      rows.push([`Sicherung: ${run.name}`, run.ms])
    rows.push(['Wiederherstellen', report.backup.restore.ms])
  }
  const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })
  console.log('| Messung | ms |\n| --- | ---: |')
  for (const [label, ms] of rows)
    console.log(`| ${label} | ${number.format(ms)} |`)
  for (const { name, reason } of report.api?.unavailable ?? [])
    console.log(`- ${name}: ${reason}`)
  if (report.backup?.folderOnOtherDrive === false)
    console.log(
      'Die Ordnersicherung lief auf demselben Laufwerk wie die Arbeitskopie.',
    )
}

async function main() {
  const { values } = parseArgs({
    options: {
      bestand: { type: 'string' },
      bericht: { type: 'string' },
      wiederholungen: { type: 'string', default: '7' },
      teile: { type: 'string' },
      hilfe: { type: 'boolean' },
    },
  })
  if (values.hilfe) {
    console.log(
      'npm run bestand:messen -- --bestand <Ordner> --bericht <Datei.json> [--wiederholungen 7] [--teile api,plaene,start,takt,sicherung]',
    )
    return
  }
  if (!values.bestand?.trim() || !values.bericht?.trim())
    throw new ArchiveError(
      'Gib --bestand und --bericht an. Die verfügbaren Optionen zeigt --hilfe.',
    )
  const teilListe = values.teile?.split(',')
  const selected = teilListe?.filter((part): part is Part =>
    parts.some((item) => item === part),
  )
  if (selected?.length !== teilListe?.length)
    throw new ArchiveError(
      'Für --teile sind api,plaene,start,takt,sicherung möglich.',
    )
  if (!/^\d+$/u.test(values.wiederholungen))
    throw new ArchiveError(
      'Gib mit --wiederholungen eine positive ganze Zahl an.',
    )
  const cwd = process.env.INIT_CWD ?? process.cwd()
  const options = {
    bestand: resolve(cwd, values.bestand),
    bericht: resolve(cwd, values.bericht),
    wiederholungen: Number(values.wiederholungen),
    teile: selected,
  }
  const report = await withMeasurementSignals(
    'Die Messung wurde abgebrochen.',
    (signal) => measureLargeArchive(options, signal),
  )
  printSummary(report)
  if (
    report.api?.requests.some(
      ({ warmupStatus, samples }) =>
        warmupStatus !== 200 || samples.some(({ status }) => status !== 200),
    )
  )
    process.exitCode = 1
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    console.error(
      error instanceof ArchiveError
        ? error.message
        : `Messung fehlgeschlagen (${errorCode(error)}). Die verfügbaren Optionen zeigt --hilfe.`,
    )
    process.exitCode = 1
  })
}
