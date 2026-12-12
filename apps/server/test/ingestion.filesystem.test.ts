import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { tempEnvironment } from './fixtures.js'

type FsEvent = {
  id: string
  name: string
  ph: 'b' | 'e'
  args: {
    path?: string
    old_path?: string
    new_path?: string
    result?: number
  }
}

// Starting a separate Node process takes a second or more and much longer on
// a busy machine. The limit only guards against a hanging process; no waiting
// time is checked here (#51).
const processTestTimeout = 30_000

it(
  'checks the scan directory around readdir, moves the scan into the handover folder first, bounds the copy and syncs archive directories before unlink',
  { timeout: processTestTimeout },
  async () => {
    const environment = tempEnvironment()
    const scan = join(environment.POSTFUCHS_SCAN_DIR, 'eingang.pdf')
    const archive = environment.POSTFUCHS_ARCHIVE_DIR
    const staging = join(archive, '.staging')
    const tracePath = join(dirname(archive), 'trace.json')
    await mkdir(staging, { recursive: true })
    await writeFile(scan, '%PDF-1.4\n%%EOF\n')
    // The database is set up here, so the separate process below only loads
    // what one poll needs and starts quickly even on a busy machine (#51).
    openDatabase(loadConfig(environment).dataDir).sqlite.close()

    // Node's trace records the real I/O, including reads that return no bytes.
    // Run one poll in isolation so requests can be attributed to its open files.
    await promisify(execFile)(
      process.execPath,
      [
        '--import',
        'tsx',
        '--trace-event-categories',
        'node.fs.async',
        '--trace-event-file-pattern',
        tracePath,
        '--input-type=module',
        '-e',
        `
        import Database from 'better-sqlite3'
        import { drizzle } from 'drizzle-orm/better-sqlite3'
        import * as schema from './src/db/schema.ts'
        import { Scanner } from './src/ingestion/scanner.ts'
        const [staging, dataDir, archiveDir, scanDir, privateDir] = process.argv.slice(1)
        const sqlite = new Database(dataDir + '/postfuchs.sqlite')
        try {
          sqlite.pragma('foreign_keys = ON')
          const ignore = () => {}
          const logger = { trace: ignore, debug: ignore, info: ignore, warn: ignore, error: ignore, fatal: ignore, child: () => logger }
          const scanner = new Scanner(drizzle(sqlite, { schema }), archiveDir, logger, 0, 0, 0, [scanDir, privateDir])
          await scanner.poll(scanDir, 'scan', staging, new AbortController().signal)
        } finally {
          sqlite.close()
        }
      `,
        staging,
        environment.POSTFUCHS_DATA_DIR,
        archive,
        environment.POSTFUCHS_SCAN_DIR,
        environment.POSTFUCHS_SCAN_PRIVATE_DIR,
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: {
          ...environment,
          TMPDIR: process.env.TMPDIR,
        },
        encoding: 'utf8',
        // Ends a hanging process before the test limit; not a checked waiting
        // time (#51).
        timeout: 25_000,
      },
    )
    const { traceEvents } = JSON.parse(await readFile(tracePath, 'utf8')) as {
      traceEvents: FsEvent[]
    }
    const events = traceEvents.filter(({ name }) =>
      [
        'lstat',
        'scandir',
        'readdir',
        'open',
        'read',
        'fsync',
        'rename',
        'unlink',
      ].includes(name),
    )
    // The folder identity is checked directly before and after reading it, and
    // again before the scan file is removed.
    const scanDirCalls = events
      .filter(
        ({ ph, args }) =>
          ph === 'b' && args.path === environment.POSTFUCHS_SCAN_DIR,
      )
      .map(({ name }) => name)
    expect(scanDirCalls.join(',')).toContain('lstat,scandir,lstat')
    expect(scanDirCalls.filter((name) => name === 'scandir')).toHaveLength(1)
    expect(scanDirCalls.at(-1)).toBe('lstat')

    // The scan is first moved into the handover folder inside the scan folder,
    // through that folder opened right before (by its handle, not its path).
    const handover = `${environment.POSTFUCHS_SCAN_DIR}/.postfuchs-uebergabe`
    const move = events.findIndex(
      ({ name, ph, args }) =>
        name === 'rename' && ph === 'b' && args.old_path === scan,
    )
    let opening = -1
    events.slice(0, Math.max(move, 0)).forEach(({ name, ph, args }, index) => {
      if (name === 'open' && ph === 'b' && args.path === handover)
        opening = index
    })
    const folder = events.find(
      ({ name, ph, id }, index) =>
        index > opening &&
        name === 'open' &&
        ph === 'e' &&
        id === events[opening]?.id,
    )?.args.result
    const target = /^\/proc\/self\/fd\/(\d+)\/([0-9a-f-]{36})\/datei$/u.exec(
      events[move]?.args.new_path ?? '',
    )
    expect(opening).toBeGreaterThanOrEqual(0)
    expect(Number(target?.[1])).toBe(folder)
    const handedOver = `${handover}/${target?.[2]}/datei`
    const stagingOpen = events.findIndex(
      ({ name, ph, args }) =>
        name === 'open' && ph === 'b' && args.path?.startsWith(staging + '/'),
    )
    const rename = events.findIndex(
      ({ name, ph, args }) =>
        name === 'rename' &&
        ph === 'b' &&
        args.new_path?.endsWith('/original.pdf'),
    )
    const unlink = events.findIndex(
      ({ name, ph, args }) =>
        name === 'unlink' && ph === 'b' && args.path === handedOver,
    )
    // The scan's name in the scan folder is never deleted.
    expect(
      events.filter(
        ({ name, args }) => name === 'unlink' && args.path === scan,
      ),
    ).toEqual([])
    expect(move).toBeGreaterThanOrEqual(0)
    expect(stagingOpen).toBeGreaterThan(move)
    expect(rename).toBeGreaterThan(stagingOpen)
    const renamed = events.findIndex(
      ({ name, ph, id, args }, index) =>
        index > rename &&
        name === 'rename' &&
        ph === 'e' &&
        id === events[rename]?.id &&
        args.result === 0,
    )
    expect(renamed).toBeGreaterThan(rename)
    expect(unlink).toBeGreaterThan(renamed)
    expect(
      events
        .slice(stagingOpen, rename)
        .filter(({ name, ph }) => name === 'read' && ph === 'e')
        .map(({ args }) => args.result),
    ).toEqual([15])

    // Each sync must complete successfully after the rename and before unlink.
    let opened: string | undefined
    const syncedDirectories = []
    for (const { name, ph, args } of events.slice(renamed + 1, unlink)) {
      if (name === 'open' && ph === 'b') opened = args.path
      if (name === 'fsync' && ph === 'e' && args.result === 0)
        syncedDirectories.push(opened?.slice(archive.length))
    }
    expect(syncedDirectories).toEqual([
      expect.stringMatching(/^\/\d{4}\/\d{2}\/[a-f0-9]{64}$/u),
      expect.stringMatching(/^\/\d{4}\/\d{2}$/u),
      expect.stringMatching(/^\/\d{4}$/u),
      '',
    ])
  },
)
