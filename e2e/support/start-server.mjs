import { subscribe } from 'node:diagnostics_channel'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seeds } from '../seed/index.mjs'
import { notizen, notizenTime } from '../seed/notizen.mjs'
import { regalStart } from '../seed/regal-start.mjs'
import { webseite, webseiteEn, webseiteTime } from '../seed/webseite.mjs'
import { createRunDir } from './run-dirs.mjs'
import { runIdHeader } from './servers.mjs'

// Every answer names the run this server belongs to; global-setup.ts checks it.
const runId = process.env.POSTFUCHS_E2E_RUN_ID ?? ''
subscribe('http.server.request.start', ({ response }) =>
  response.setHeader(runIdHeader, runId),
)

// The filing list needs a fixed letter count. Shelf setup needs its own
// installation because all accounts share the setup marker. Notes need a
// fixed calendar without changing the clock of the other test servers.
const seedSets = {
  ablage: seeds.filter(({ name }) => ['basis', 'ablage'].includes(name)),
  'regal-start': [regalStart],
  notizen: [notizen],
  webseite: [webseite],
  'webseite-en': [webseiteEn],
}
const serverName = process.env.POSTFUCHS_E2E_SERVER ?? 'haupt'
if (serverName !== 'haupt' && !(serverName in seedSets)) {
  console.error(`POSTFUCHS_E2E_SERVER „${serverName}“ ist unbekannt.`)
  process.exit(1)
}
const activeSeeds = seedSets[serverName] ?? seeds
const attempts = Number(process.env.POSTFUCHS_E2E_RETRIES ?? 0) + 1
const testTimes = new Map([
  ['notizen', notizenTime],
  ['webseite', webseiteTime],
  ['webseite-en', webseiteTime],
])
const testTime = testTimes.get(serverName)

// Same file permissions as the real server (apps/server/src/index.ts).
process.umask(0o077)

const serverRoot = new URL('../../apps/server/', import.meta.url)
const serverEntry = new URL('dist/index.js', serverRoot)
const webEntry = new URL('../../apps/web/dist/index.html', import.meta.url)

if (!existsSync(serverEntry) || !existsSync(webEntry)) {
  console.error('Bitte zuerst `npm run build` ausführen.')
  process.exit(1)
}

// The main server keeps e2e/.run/<pid> (scan-folder.ts looks there).
const runDir = createRunDir(
  fileURLToPath(
    new URL(
      serverName === 'haupt' ? '../.run/' : `../.run/${serverName}/`,
      import.meta.url,
    ),
  ),
)
// scan-folder.ts finds this run's folder by the run id, even if a server of
// an aborted run in this checkout still runs next to it.
writeFileSync(join(runDir, 'run-id'), runId)
const directories = {
  POSTFUCHS_SCAN_DIR: join(runDir, 'scan'),
  POSTFUCHS_SCAN_PRIVATE_DIR: join(runDir, 'scan-privat'),
  POSTFUCHS_SCAN_LEGACY_DIR: join(runDir, 'scan-altbestand'),
  POSTFUCHS_ARCHIVE_DIR: join(runDir, 'archiv'),
  POSTFUCHS_DATA_DIR: join(runDir, 'db'),
  // Stands in for a share of the NAS mounted on the server (#69).
  POSTFUCHS_BACKUP_DIR: join(runDir, 'sicherung'),
}

process.once('exit', () => {
  try {
    rmSync(runDir, { recursive: true, force: true })
  } catch {
    console.error('Der PostFuchs-Testordner konnte nicht entfernt werden.')
    process.exitCode = 1
  }
})

delete process.env.ANTHROPIC_API_KEY

try {
  for (const directory of Object.values(directories)) {
    mkdirSync(directory, { recursive: true })
  }

  const require = createRequire(new URL('package.json', serverRoot))
  const Database = require('better-sqlite3')
  const { drizzle } = require('drizzle-orm/better-sqlite3')
  const { migrate } = require('drizzle-orm/better-sqlite3/migrator')
  const sqlite = new Database(
    join(directories.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite'),
  )
  try {
    // As in openDatabase: table rebuilds need foreign key enforcement off,
    // and better-sqlite3 switches it on by default.
    sqlite.pragma('foreign_keys = OFF')
    migrate(drizzle(sqlite), {
      migrationsFolder: fileURLToPath(new URL('drizzle/', serverRoot)),
    })
    sqlite.pragma('foreign_keys = ON')
    for (const seed of activeSeeds)
      seed.run(sqlite, {
        archiveDir: directories.POSTFUCHS_ARCHIVE_DIR,
        attempts,
        notizenAttempts: serverName === 'notizen' ? attempts : 1,
        notizenNow: testTime ? new Date(testTime) : undefined,
      })
  } finally {
    sqlite.close()
  }

  Object.assign(process.env, directories, {
    NODE_ENV: 'test',
    POSTFUCHS_SETUP_CODE: 'postfuchs-test-setup-code-159',
    LOG_LEVEL: 'warn',
    POSTFUCHS_HOST: '127.0.0.1',
    // The SFTP receiver for scanners (#68) on a free port; the page shows it.
    POSTFUCHS_SFTP_PORT: '0',
    // The seeds and expectations count days in Berlin (#84), whatever the
    // environment of the test run says.
    POSTFUCHS_TIME_ZONE: 'Europe/Berlin',
    POSTFUCHS_E2E_TIME: testTime ?? '',
  })
  await import(serverEntry.href)
} catch (error) {
  // Only invented test data is involved here, so the cause may be printed.
  console.error(
    'Die PostFuchs-Testumgebung konnte nicht eingerichtet werden:',
    error instanceof Error ? error.message : error,
  )
  process.exitCode = 1
}
