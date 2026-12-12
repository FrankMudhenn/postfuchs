import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { BrowserContextOptions, Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { registerCalendarFunctions } from '../../src/calendar.js'
import { loadConfig } from '../../src/config.js'
import { readShelf } from '../../src/folders/queries.js'
import { errorCode } from '../../src/ingestion/errors.js'
import { resetPassword } from '../../src/reset-password.js'
import { selectExamples } from './measure-api.js'
import type { Targets } from './measure-browser-pages.js'
import {
  localEnvironment,
  withMeasurementServer,
} from './measure-browser-server.js'
import {
  archiveMeasurementPaths,
  disableOutgoingServices,
  findArchiveUsername,
  prepareArchiveCopy,
  withMeasurementSignals,
} from './measure-copy.js'
import { ArchiveError } from './run.js'

const serverEntry = fileURLToPath(
  new URL('../../dist/index.js', import.meta.url),
)
const webIndex = fileURLToPath(
  new URL('../../../web/dist/index.html', import.meta.url),
)
const timeout = 30_000

async function requireBuild() {
  const built = await Promise.all(
    [serverEntry, webIndex].map(async (path) =>
      (
        await stat(path).catch((error: unknown) => {
          if (errorCode(error) === 'ENOENT') return undefined
          throw error
        })
      )?.isFile(),
    ),
  )
  if (!built.every(Boolean))
    throw new ArchiveError(
      'Der Server oder die Oberfläche fehlt. Führe zuerst npm run build aus.',
    )
}

function prepareBrowserData(path: string) {
  const sqlite = new Database(path, { readonly: true, fileMustExist: true })
  // readShelf uses the server's own SQL functions (local_day).
  registerCalendarFunctions(sqlite)
  try {
    const username = findArchiveUsername(sqlite)
    if (!username)
      throw new ArchiveError('Im Bestand gibt es kein aktives Konto.')
    const { sender, longest, openPayment } = selectExamples(sqlite)
    const folder = readShelf(sqlite).folders.sort(
      (a, b) => b.letterCount - a.letterCount || a.id - b.id,
    )[0]
    const year = folder?.years
      .filter(({ year }) => year !== null)
      .sort(
        (a, b) =>
          b.letterCount - a.letterCount ||
          (b.year ?? '').localeCompare(a.year ?? ''),
      )[0]?.year
    const payment =
      openPayment?.id ??
      sqlite
        .prepare<[], number>(
          `
      SELECT p.id FROM payment p JOIN document d ON d.id = p.document_id
      WHERE d.deleted_at IS NULL ORDER BY p.id LIMIT 1
    `,
        )
        .pluck()
        .get()
    const targets: Targets = {
      folder: folder && year ? { id: folder.id, year } : undefined,
      sender,
      document: longest?.document,
      payment,
    }
    const choiceLetter =
      targets.document ??
      sqlite
        .prepare<[], number>(
          `
      SELECT id FROM document WHERE deleted_at IS NULL ORDER BY id LIMIT 1
    `,
        )
        .pluck()
        .get()
    return { username, targets, choiceLetter }
  } finally {
    sqlite.close()
  }
}

async function signIn(page: Page, username: string, password: string) {
  await page.goto('/anmelden', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Benutzername', { exact: true }).fill(username)
  await page.getByLabel('Passwort', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click()
  await page
    .getByRole('heading', { name: 'Zu erledigen', exact: true })
    .waitFor()
}

async function browserRuns(
  baseURL: string,
  work: string,
  signal: AbortSignal,
  { username, targets, choiceLetter }: ReturnType<typeof prepareBrowserData>,
  password: string,
) {
  // Playwright creates its profile and artifact directories in os.tmpdir().
  const originalTmp = process.env.TMPDIR
  process.env.TMPDIR = work
  // Playwright's debug output can include arguments passed to fill().
  delete process.env.DEBUG
  delete process.env.PWDEBUG
  try {
    const { chromium, devices } = await import('@playwright/test')
    const { measurePages, measureScrolling, measureChoices } =
      await import('./measure-browser-pages.js')
    signal.throwIfAborted()
    const browser = await chromium
      .launch({
        headless: true,
        timeout,
        env: localEnvironment(work),
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
      .catch(() => {
        throw new ArchiveError(
          'Chromium konnte nicht gestartet werden. Prüfe, ob Chromium für Playwright verfügbar ist.',
        )
      })
    const closeOnAbort = () => {
      void browser.close().catch(() => undefined)
    }
    signal.addEventListener('abort', closeOnAbort, { once: true })
    try {
      signal.throwIfAborted()
      const chromiumVersion = browser.version()
      const profiles: { name: string; options: BrowserContextOptions }[] = [
        {
          name: 'Rechner',
          options: { viewport: { width: 1280, height: 800 } },
        },
        { name: 'Handy', options: devices['Pixel 7'] },
      ]
      const runs = []
      for (const { name, options } of profiles) {
        const context = await browser.newContext({
          ...options,
          baseURL,
          locale: 'de-DE',
          timezoneId: 'Europe/Berlin',
        })
        // tsx keeps function names with a helper that does not exist in the
        // page; functions passed to evaluate() would otherwise fail there.
        await context.addInitScript('globalThis.__name = (f) => f')
        let stage = 'Anmeldung'
        try {
          const page = await context.newPage()
          page.setDefaultTimeout(timeout)
          page.setDefaultNavigationTimeout(timeout)
          await signIn(page, username, password)
          const cdp = await context.newCDPSession(page)
          await cdp.send('Performance.enable')
          stage = 'Seiten'
          const pages = await measurePages(page, cdp, targets)
          stage = 'Ablage scrollen und blättern'
          const scrolling = await measureScrolling(page, cdp)
          stage = 'Auswahllisten'
          const choices = await measureChoices(page, choiceLetter)
          runs.push({
            name,
            viewport: options.viewport,
            pages,
            scrolling,
            choices,
          })
        } catch (error) {
          signal.throwIfAborted()
          // Playwright's message names the locator; it may quote typed text,
          // so it is shown only on request.
          if (process.env.POSTFUCHS_MESSUNG_DETAILS === '1')
            console.error(
              String(error).replaceAll(password, '***').slice(0, 600),
            )
          const reason =
            error instanceof ArchiveError
              ? error.message.replaceAll(password, '***')
              : 'Der erwartete Zustand wurde nicht erreicht.'
          throw new ArchiveError(`${name}, ${stage}: ${reason}`)
        } finally {
          await context.close()
        }
      }
      return { chromiumVersion, runs }
    } finally {
      signal.removeEventListener('abort', closeOnAbort)
      await browser.close()
    }
  } finally {
    if (originalTmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = originalTmp
  }
}

async function measure(bestand: string, bericht: string, signal: AbortSignal) {
  await requireBuild()
  const { source, temp, reportPath } = await archiveMeasurementPaths(
    bestand,
    bericht,
  )
  const loadAtStart = loadavg()
  const work = await mkdtemp(join(temp, 'postfuchs-browser-'))
  let stage = 'Arbeitskopie'
  try {
    const { directories, copyMs, databasePath } = await prepareArchiveCopy(
      source,
      work,
      signal,
    )
    signal.throwIfAborted()
    stage = 'Datenbank und Anmeldung'
    disableOutgoingServices(databasePath)
    const examples = prepareBrowserData(databasePath)
    const password = await resetPassword(
      loadConfig({ NODE_ENV: 'production', ...directories }),
      examples.username,
    )
    stage = 'Messserver und Chromium'
    const { chromiumVersion, runs } = await withMeasurementServer(
      serverEntry,
      work,
      directories,
      signal,
      (baseURL) => browserRuns(baseURL, work, signal, examples, password),
    )
    signal.throwIfAborted()
    const report = {
      environment: { chromiumVersion, loadAtStart, loadAtEnd: loadavg() },
      copyMs,
      runs,
    }
    stage = 'Bericht'
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    return report
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ArchiveError) throw error
    throw new ArchiveError(
      `${stage}: Messung fehlgeschlagen (${errorCode(error)}).`,
    )
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

function printSummary({ runs }: Awaited<ReturnType<typeof measure>>) {
  const format = (value: number | undefined) =>
    value === undefined
      ? '–'
      : value.toLocaleString('de-DE', { maximumFractionDigits: 2 })
  console.log('| Seite | Rechner, ms | Handy, ms |\n| --- | ---: | ---: |')
  const [desktop, mobile] = runs
  if (!desktop || !mobile) return
  for (const [index, result] of desktop.pages.entries())
    console.log(
      `| ${result.name} | ${format(result.medians?.readyMs)} | ${format(mobile.pages[index]?.medians?.readyMs)} |`,
    )
  console.log(
    '\n| Ablage | Briefe auf Seite 1 | 20 Scrollschritte, ms | Bilder/s | Blättern, ms |\n| --- | ---: | ---: | ---: | --- |',
  )
  for (const {
    name,
    scrolling: { letters, scroll, turns },
  } of runs)
    console.log(
      `| ${name} | ${letters} | ${format(scroll?.durationMs)} | ${format(scroll?.framesPerSecond ?? undefined)} | ${turns.map(({ page, ms }) => `S. ${page}: ${format(ms)}`).join(', ') || '–'} |`,
    )
}

async function main() {
  const { values } = parseArgs({
    options: {
      bestand: { type: 'string' },
      bericht: { type: 'string' },
      hilfe: { type: 'boolean' },
    },
  })
  if (values.hilfe) {
    console.log(
      'npm run bestand:browser -- --bestand <Ordner> --bericht <Datei.json>',
    )
    return
  }
  if (!values.bestand?.trim() || !values.bericht?.trim())
    throw new ArchiveError(
      'Gib --bestand und --bericht an. Die verfügbaren Optionen zeigt --hilfe.',
    )

  const cwd = process.env.INIT_CWD ?? process.cwd()
  const bestand = resolve(cwd, values.bestand)
  const bericht = resolve(cwd, values.bericht)
  const report = await withMeasurementSignals(
    'Die Browser-Messung wurde abgebrochen.',
    (signal) => measure(bestand, bericht, signal),
  )
  printSummary(report)
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    console.error(
      error instanceof ArchiveError
        ? error.message
        : `Browser-Messung fehlgeschlagen (${errorCode(error)}).`,
    )
    process.exitCode = 1
  })
}
