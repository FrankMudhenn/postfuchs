import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  cpSync,
  openSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import Fastify from 'fastify'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DataFileError } from '../src/auth/secret.js'
import { folderTarget } from '../src/backup/folder-target.js'
import { smbTarget } from '../src/backup/smb-target.js'
import { webdavTarget } from '../src/backup/webdav-target.js'
import { restoreBackup, setUpAgain } from '../src/backup/restore.js'
import {
  nextReadBackPrefix,
  runBackup,
  uploadObject,
} from '../src/backup/run.js'
import { homeAddress, isHomeAddress } from '../src/backup/home-network.js'
import {
  BackupError,
  checkRelativePath,
  type TargetSession,
} from '../src/backup/target.js'
import { loadConfig, Secret } from '../src/config.js'
import { migrateDatabase, openDatabase } from '../src/database.js'
import * as schema from '../src/db/schema.js'
import { documents, userAccounts } from '../src/db/schema.js'
import { registerDocumentRoutes } from '../src/documents/routes.js'
import { startIngestion } from '../src/ingestion/index.js'
import { tempEnvironment } from './fixtures.js'
import { stageMigrations } from './stage-migrations.js'
import { missingSmbTools, smbFixture, smbHost } from './smb-fixture.js'
import {
  startWebDavServer,
  webdavPassword,
  webdavUser,
} from './webdav-fixture.js'

it('points to the calendar page when the password must be entered after a restore', () => {
  expect(setUpAgain).toContain(
    'Trag das Passwort für deinen Kalender unter „Einstellungen“ → „Kalender“ neu ein.',
  )
})

function sha256(content: Buffer | string) {
  return createHash('sha256').update(content).digest('hex')
}

function tempFolder(prefix: string) {
  const folder = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

// Invented letters; paths as the archive lays them out (#20).
const letterA = Buffer.from('%PDF-1.4 Erfundener Brief A von der Stadtkasse')
const letterB = Buffer.from('%PDF-1.4 Erfundener Brief B, privat')
const initialFiles: Record<string, Buffer> = {
  [`2026/10/${sha256(letterA)}/original.pdf`]: letterA,
  [`2026/10/${sha256(letterA)}/durchsuchbar.pdf`]: Buffer.from(
    '%PDF-1.4 durchsuchbar A',
  ),
  [`2026/11/${sha256(letterB)}/original.pdf`]: letterB,
  [`2026/11/${sha256(letterB)}/seiten/seite-001.jpg`]: Buffer.from('Bild B'),
}

function source() {
  const config = loadConfig(tempEnvironment())
  const { sqlite, db } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  for (const [path, content] of Object.entries(initialFiles))
    putFile(config.archiveDir, path, content)
  db.insert(userAccounts)
    .values({
      username: 'anna',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
      displayName: 'Anna',
    })
    .run()
  // Letter B is a private letter; its row must come back as private.
  db.insert(documents)
    .values({
      sha256: sha256(letterB),
      source: 'privat',
      originalFileName: 'Erfundener Brief B.pdf',
      originalPath: `2026/11/${sha256(letterB)}/original.pdf`,
      receivedAt: '2026-11-20 10:00:00',
      ocrStatus: 'complete',
      analysisStatus: 'skipped',
    })
    .run()
  return { config, sqlite, db }
}

function putFile(root: string, path: string, content: Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

function filesBelow(root: string, prefix = ''): Record<string, Buffer> {
  const files: Record<string, Buffer> = {}
  for (const entry of readdirSync(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(files, filesBelow(root, path))
    else files[path] = readFileSync(join(root, path))
  }
  return files
}

/**
 * Every entry below root, without following links: Node's recursive
 * readdirSync follows a link to a folder, so a test link pointing back up
 * walks a loop until the kernel answers ELOOP (#245).
 */
function namesBelow(root: string, prefix = ''): string[] {
  const names: string[] = []
  for (const entry of readdirSync(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    names.push(path)
    if (entry.isDirectory()) names.push(...namesBelow(root, path))
  }
  return names.sort()
}

function archiveFiles(archiveDir: string) {
  const files = filesBelow(archiveDir)
  return Object.fromEntries(
    Object.entries(files).filter(([path]) => /^\d{4}\//u.test(path)),
  )
}

async function folderSession(root: string) {
  return folderTarget({ root, otherDrivesThan: [] }).open()
}

function backupOf(
  context: ReturnType<typeof source>,
  target: string,
  open?: () => Promise<TargetSession>,
) {
  return async (
    at: string,
    extra: {
      keepDays?: number
      retention?: Parameters<typeof runBackup>[0]['retention']
      ownUnfinished?: Set<string>
      readBack?: ReturnType<Parameters<typeof runBackup>[0]['loadReadBack']>
      onPruneHeld?: Parameters<typeof runBackup>[0]['onPruneHeld']
      session?: (session: TargetSession) => TargetSession
      signal?: AbortSignal
    } = {},
  ) => {
    const plain = await (open ?? (() => folderSession(target)))()
    if (open) onTestFinished(() => plain.close())
    return runBackup({
      sqlite: context.sqlite,
      db: context.db,
      archiveDir: context.config.archiveDir,
      dataDir: context.config.dataDir,
      session: extra.session ? extra.session(plain) : plain,
      retention: extra.retention ?? {
        days: extra.keepDays ?? 14,
        weeks: 0,
        months: 0,
        years: 0,
      },
      loadReadBack: () => extra.readBack ?? { prefix: '0', damaged: new Set() },
      now: () => new Date(at),
      ownUnfinished: extra.ownUnfinished,
      onPruneHeld: extra.onPruneHeld,
      signal: extra.signal,
    })
  }
}

const standsOf = (target: string) =>
  readdirSync(join(target, 'postfuchs-sicherung/staende')).sort()
const objectsOf = (target: string) =>
  readdirSync(join(target, 'postfuchs-sicherung/objekte'))
    .flatMap((prefix) =>
      readdirSync(join(target, 'postfuchs-sicherung/objekte', prefix)),
    )
    .sort()

const zoomCacheFile =
  '.vorschau/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/seite-001.jpg'
const absentHash =
  '8f00000000000000000000000000000000000000000000000000000000000000'

async function expectRejectedOverwrite(source: string, reason: string) {
  const destination = loadConfig(tempEnvironment())
  openDatabase(destination.dataDir).sqlite.close()
  const main = join(destination.dataDir, 'postfuchs.sqlite')
  const before = sha256(readFileSync(main))
  await expect(
    restoreBackup({
      source,
      archiveDir: destination.archiveDir,
      dataDir: destination.dataDir,
      overwrite: true,
    }),
  ).rejects.toThrow(reason)
  expect(sha256(readFileSync(main))).toBe(before)
  expect(
    existsSync(join(destination.dataDir, 'wiederherstellung-laeuft')),
  ).toBe(false)
}

describe('restoring a stand with unreadable archive objects', () => {
  const original =
    '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/original.pdf'
  const ocr =
    '2026/10/54aaf9dcc43aae914660149f9062e64d5444bf31070051bbe357edcf7ba2dde6/durchsuchbar.pdf'

  async function fixture(
    ocrStatus: 'pending' | 'complete' = 'complete',
    purging = false,
  ) {
    const context = source()
    context.sqlite.prepare('UPDATE document SET ocr_status = ?').run(ocrStatus)
    context.sqlite.exec(`
      INSERT INTO sender (name, normalized_name) VALUES ('Lesewerkstatt', 'lesewerkstatt');
      UPDATE document SET sender_id = (SELECT id FROM sender WHERE name = 'Lesewerkstatt'),
        subject = 'Einladung', letter_date = '2026-11-18', summary = 'Vertraulicher Briefinhalt';
    `)
    if (purging)
      context.sqlite.exec(
        "UPDATE document SET deleted_at = '2026-10-01', purge_started_at = '2026-11-01'",
      )
    const target = tempFolder('postfuchs-ziel-')
    const { stand } = await backupOf(
      context,
      target,
    )('2026-11-23T03:00:00.000Z')
    const manifestPath = join(
      target,
      'postfuchs-sicherung/staende',
      stand,
      'manifest.json',
    )
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      database: { sha256: string; size: number }
      files: { path: string; sha256: string }[]
    }
    const object = (hash: string) =>
      join(target, 'postfuchs-sicherung/objekte', hash.slice(0, 2), hash)
    const objects = new Map(
      manifest.files.map((file) => [file.path, object(file.sha256)]),
    )
    const destination = tempEnvironment()
    const options = {
      source: target,
      archiveDir: destination.POSTFUCHS_ARCHIVE_DIR,
      dataDir: destination.POSTFUCHS_DATA_DIR,
    }
    return {
      options,
      destination,
      objects,
      manifest,
      manifestPath,
      database: object(manifest.database.sha256),
    }
  }

  const page =
    '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/seiten/seite-001.jpg'

  it.each(['missing', 'checksum', 'short', 'long'])(
    'skips only the %s object in an empty installation',
    async (damage) => {
      const { options, objects } = await fixture()
      const object = objects.get(original)!
      if (damage === 'missing') rmSync(object)
      else
        writeFileSync(
          object,
          Buffer.alloc(damage === 'short' ? 34 : damage === 'long' ? 36 : 35),
        )
      const result = await restoreBackup({ ...options, skipDamaged: true })
      expect(result).toMatchObject({
        files: 3,
        bytes: 75,
        skippedFiles: [original],
        affectedLetters: [
          {
            id: 1,
            sender: 'Lesewerkstatt',
            date: '2026-11-18',
            title: 'Einladung',
          },
        ],
      })
      expect(existsSync(join(options.archiveDir, original))).toBe(false)
      expect(readFileSync(join(options.archiveDir, page), 'utf8')).toBe(
        'Bild B',
      )
    },
  )

  it('skips an intact object with a wrong manifest size', async () => {
    const { options } = await fixture()
    const path = join(
      options.source,
      'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
    )
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      files: { path: string; size: number }[]
    }
    manifest.files.find((file) => file.path === original)!.size = 36
    writeFileSync(path, JSON.stringify(manifest))
    const result = await restoreBackup({ ...options, skipDamaged: true })
    expect(result.skippedFiles).toEqual([original])
    expect(existsSync(join(options.archiveDir, original))).toBe(false)
  })

  it('refuses a directory in place of an object even with consent', async () => {
    const { options, objects } = await fixture()
    const object = objects.get(original)!
    rmSync(object)
    mkdirSync(object)
    await expect(
      restoreBackup({ ...options, skipDamaged: true }),
    ).rejects.toThrow('keine gewöhnliche Datei')
    expect(existsSync(options.archiveDir)).toBe(false)
  })

  it.each(['archive', 'data', 'overwrite', 'cache', 'link'])(
    'rejects %s before any destination change even with a valid stand',
    async (kind) => {
      const { options } = await fixture()
      const root = dirname(options.dataDir)
      if (kind === 'archive')
        putFile(
          options.archiveDir,
          original,
          Buffer.from('letzte lokale Kopie'),
        )
      if (kind === 'cache')
        putFile(options.archiveDir, zoomCacheFile, Buffer.from('alte Vorschau'))
      if (kind === 'data') {
        mkdirSync(options.dataDir)
        openDatabase(options.dataDir).sqlite.close()
      }
      if (kind === 'link') {
        mkdirSync(options.archiveDir)
        symlinkSync(root, join(options.archiveDir, '2026'))
      }
      const names = namesBelow(root)
      if (kind === 'link')
        expect(names).toEqual(['archiv', 'archiv/2026', 'scan', 'scan-privat'])
      const before = kind === 'link' ? undefined : filesBelow(root)
      await expect(
        restoreBackup({
          ...options,
          skipDamaged: true,
          overwrite: kind === 'overwrite',
        }),
      ).rejects.toThrow('leere Installation')
      expect(namesBelow(root)).toEqual(names)
      if (before) expect(filesBelow(root)).toEqual(before)
    },
  )

  it('standard restore reports an occupied database before checking backup bytes', async () => {
    const { options, database } = await fixture()
    putFile(
      options.dataDir,
      'postfuchs.sqlite',
      Buffer.from('bestehende Datenbank'),
    )
    writeFileSync(database, 'defekt')
    await expect(restoreBackup(options)).rejects.toThrow(
      /^Im Datenordner liegt schon eine Datenbank\. Wiederherstellen schreibt nur in einen leeren Datenordner; mit --ueberschreiben wird sie ersetzt\.$/u,
    )
  })

  it('never installs a fresh database from an empty SQLite file with a valid checksum', async () => {
    const { options, manifest, manifestPath } = await fixture()
    const empty = new Database(':memory:')
    empty.exec('VACUUM')
    const bytes = empty.serialize()
    empty.close()
    const hash = sha256(bytes)
    putFile(
      options.source,
      `postfuchs-sicherung/objekte/${hash.slice(0, 2)}/${hash}`,
      bytes,
    )
    manifest.database = { sha256: hash, size: bytes.length }
    writeFileSync(manifestPath, JSON.stringify(manifest))
    await expectRejectedOverwrite(
      options.source,
      'Die Datenbank der Sicherung ist beschädigt.',
    )
  })

  it('standard restore publishes archive files before noticing an already damaged database', async () => {
    const { options, database } = await fixture()
    writeFileSync(database, 'defekt')
    const progress: number[] = []
    await expect(
      restoreBackup({ ...options, onProgress: (n) => progress.push(n) }),
    ).rejects.toThrow(
      'Eine Datei der Sicherung ist beschädigt (Prüfsumme stimmt nicht). Bitte nimm einen anderen Stand.',
    )
    expect(progress).toEqual([1, 2, 3, 4])
    expect(readFileSync(join(options.archiveDir, page), 'utf8')).toBe('Bild B')
    expect(existsSync(join(options.dataDir, 'wiederherstellung-laeuft'))).toBe(
      true,
    )
  })

  it('rejects manifest file names differing only in case even with intact objects', async () => {
    const { options } = await fixture()
    const path = join(
      options.source,
      'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
    )
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      files: { path: string }[]
    }
    manifest.files.find((file) => file.path === page)!.path = original.replace(
      'original.pdf',
      'Original.pdf',
    )
    writeFileSync(path, JSON.stringify(manifest))
    await expect(
      restoreBackup({ ...options, skipDamaged: true }),
    ).rejects.toThrow('widersprüchliche Dateipfade')
    expect(existsSync(options.archiveDir)).toBe(false)
  })

  it.each([
    'notiz.',
    'mappe./notiz',
    'notiz. ',
    'notiz ',
    'café',
    'cafe\u0301',
  ])(
    'rejects a non-portable manifest name (%s) before creating either target',
    async (name) => {
      const { options, manifest, manifestPath } = await fixture()
      manifest.files[0]!.path = '2026/11/' + name
      writeFileSync(manifestPath, JSON.stringify(manifest))
      await expect(
        restoreBackup({ ...options, skipDamaged: true }),
      ).rejects.toThrow()
      expect(existsSync(options.archiveDir)).toBe(false)
      expect(existsSync(options.dataDir)).toBe(false)
    },
  )

  it.each(['archiveDir', 'dataDir'] as const)(
    'checks %s again after preflight before creating folders or locks',
    async (folder) => {
      const { options, objects } = await fixture()
      rmSync(objects.get(page)!)
      const target = options[folder]
      mkdirSync(target)
      const other =
        folder === 'archiveDir' ? options.dataDir : options.archiveDir
      const path = join(target, 'belegt')
      await expect(
        restoreBackup({
          ...options,
          skipDamaged: true,
          onSkipped: () => writeFileSync(path, 'vorhanden'),
        }),
      ).rejects.toThrow('leere Installation')
      expect(readdirSync(target)).toEqual(['belegt'])
      expect(readFileSync(path, 'utf8')).toBe('vorhanden')
      expect(existsSync(other)).toBe(false)
    },
  )

  it.each([255, 256])(
    'checks a %i-byte component even for an omitted entry',
    async (length) => {
      const { options, objects, manifest, manifestPath } = await fixture()
      rmSync(objects.get(page)!)
      const path = '2026/11/' + 'a'.repeat(length) + '/blatt'
      manifest.files.find((file) => file.path === page)!.path = path
      writeFileSync(manifestPath, JSON.stringify(manifest))
      const restore = restoreBackup({ ...options, skipDamaged: true })
      if (length === 255) {
        expect((await restore).skippedFiles).toEqual([path])
      } else {
        await expect(restore).rejects.toThrow('Dateipfad')
        expect(existsSync(options.archiveDir)).toBe(false)
        expect(existsSync(options.dataDir)).toBe(false)
      }
    },
  )

  it('reports a skipped page of a letter whose purge had begun', async () => {
    const { options, objects } = await fixture('complete', true)
    rmSync(objects.get(page)!)
    const result = await restoreBackup({ ...options, skipDamaged: true })
    expect(result.affectedLetters).toEqual([
      {
        id: 1,
        sender: 'Lesewerkstatt',
        date: '2026-11-18',
        title: 'Einladung',
      },
    ])
  })

  it('can skip every archive file, listing a letter only once', async () => {
    const { options, objects } = await fixture()
    for (const object of objects.values()) rmSync(object)
    const result = await restoreBackup({ ...options, skipDamaged: true })
    expect(result).toMatchObject({
      files: 0,
      bytes: 0,
      skippedFiles: [
        ocr,
        '2026/10/54aaf9dcc43aae914660149f9062e64d5444bf31070051bbe357edcf7ba2dde6/original.pdf',
        original,
        page,
      ],
      affectedLetters: [{ id: 1 }],
      missingOriginals: 1,
    })
    expect(existsSync(join(options.archiveDir, '2026'))).toBe(false)
    expect(existsSync(join(options.dataDir, 'postfuchs.sqlite'))).toBe(true)
  })

  it('rejects a conflicting manifest before creating a directory at a skipped path', async () => {
    const { options, objects } = await fixture()
    rmSync(objects.get(original)!)
    const path = join(
      options.source,
      'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
    )
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      files: { path: string }[]
    }
    manifest.files.find((file) => file.path === page)!.path =
      original + '/seite.jpg'
    writeFileSync(path, JSON.stringify(manifest))
    await expect(
      restoreBackup({ ...options, skipDamaged: true }),
    ).rejects.toThrow('widersprüchliche Dateipfade')
    expect(existsSync(options.archiveDir)).toBe(false)
  })

  it('aborts on a bad database even with consent and damaged archive files', async () => {
    const { options, database, objects } = await fixture()
    rmSync(objects.get(original)!)
    writeFileSync(database, 'defekt')
    await expect(
      restoreBackup({ ...options, skipDamaged: true }),
    ).rejects.toThrow('beschädigt')
    expect(existsSync(options.archiveDir)).toBe(false)
    expect(existsSync(options.dataDir)).toBe(false)
  })

  it.each(['pending', 'complete'] as const)(
    'opens a restored %s letter without its original or preview',
    async (ocrStatus) => {
      const { options, objects, destination } = await fixture(ocrStatus)
      rmSync(objects.get(original)!)
      rmSync(objects.get(page)!)
      await restoreBackup({ ...options, skipDamaged: true })
      const config = loadConfig(destination)
      const db = openDatabase(config.dataDir)
      const app = Fastify()
      registerDocumentRoutes(app, db, config, () => false)
      const intake = startIngestion(config, db.db, app.log, {
        pollIntervalMs: 25,
        missingOriginalGraceMs: 0,
      })
      try {
        await vi.waitFor(
          async () => {
            const detail = await app.inject('/api/documents/1')
            expect(detail.statusCode).toBe(200)
            expect(detail.json()).toMatchObject(
              ocrStatus === 'pending'
                ? {
                    status: 'fehler',
                    processingError: 'Das Original fehlt im Archiv.',
                  }
                : { status: 'fertig', processingError: null },
            )
          },
          { timeout: 5000 },
        )
        for (const path of ['pdf', 'pages/1']) {
          const response = await app.inject('/api/documents/1/' + path)
          expect(response.statusCode).toBe(404)
          expect(response.json()).toEqual({
            code: 'file-unavailable',
            message: 'Die Datei zu diesem Brief ist nicht verfügbar.',
          })
        }
      } finally {
        await intake.stop()
        await app.close()
        db.sqlite.close()
      }
    },
  )

  function restoreCommand(
    source: string,
    destination: ReturnType<typeof tempEnvironment>,
  ) {
    const output = tempFolder('postfuchs-ausgabe-')
    return (...args: string[]) => {
      const stdout = join(output, 'ausgabe')
      const stderr = join(output, 'fehler')
      const out = openSync(stdout, 'w')
      const err = openSync(stderr, 'w')
      try {
        const run = spawnSync(
          process.execPath,
          [
            '--import',
            'tsx',
            'apps/server/src/restore.ts',
            '--quelle',
            source,
            ...args,
          ],
          {
            env: {
              PATH: process.env.PATH,
              TMPDIR: process.env.TMPDIR,
              ...destination,
            },
            stdio: ['ignore', out, err],
            timeout: 15000,
          },
        )
        if (run.error) throw run.error
        return {
          status: run.status,
          stdout: readFileSync(stdout, 'utf8'),
          stderr: readFileSync(stderr, 'utf8'),
        }
      } finally {
        closeSync(out)
        closeSync(err)
      }
    }
  }

  it('standard CLI keeps configuration precedence over an invalid source', async () => {
    const destination = tempEnvironment()
    const command = restoreCommand(
      join(destination.POSTFUCHS_DATA_DIR, 'keine-sicherung'),
      { ...destination, POSTFUCHS_SCAN_DIR: '' },
    )
    const result = command()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Ungültige PostFuchs-Konfiguration.')
  })

  it('standard CLI keeps the complete success message for an already missing original', async () => {
    const { options, destination } = await fixture()
    const path = join(
      options.source,
      'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
    )
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      files: { path: string }[]
    }
    manifest.files = manifest.files.filter((file) => file.path !== original)
    writeFileSync(path, JSON.stringify(manifest))
    const result = restoreCommand(options.source, destination)()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(`… 20 %
… 50 %
… 70 %
… 100 %
Wiederhergestellt: Stand 2026-11-23T03-00-00Z mit 3 Dateien.
Achtung: In diesem Stand fehlt 1 Brief (die Datei fehlte beim Sichern oder war beschädigt). Ein älterer Stand hat sie vielleicht noch; die Stände zeigt --liste.
So richtest du PostFuchs wieder ein.
- Trag den KI-Schlüssel unter „Einstellungen“ → „KI-Anbieter“ neu ein.
- Die tägliche Sicherung ist ausgeschaltet. Prüfe bei „Ordner auf dem Server“ den eingebundenen Ordner. Trag bei SFTP, Windows-Freigabe (SMB), WebDAV oder FTP das NAS-Passwort neu ein. Für eine Übertragung ohne Verschlüsselung ist erneut deine ausdrückliche Zustimmung nötig. Schalte danach unter „Speicher und Sicherung“ die „Tägliche Sicherung“ wieder ein.
- Trag das Passwort für deinen Kalender unter „Einstellungen“ → „Kalender“ neu ein.
- Alle melden sich neu an.
- Übernimm am Scanner den neuen Serverschlüssel von der Seite „Scanner“.
`)
  })

  it('standard restore keeps the folder error for an absent database prefix', async () => {
    const { options } = await fixture()
    const path = join(
      options.source,
      'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
    )
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
      database: { sha256: string }
    }
    const prefix = ['aa', 'bb'].find(
      (value) =>
        !existsSync(join(options.source, 'postfuchs-sicherung/objekte', value)),
    )!
    manifest.database.sha256 = prefix.repeat(32)
    writeFileSync(path, JSON.stringify(manifest))
    await expect(restoreBackup(options)).rejects.toThrow(
      /^Die Sicherung ist unvollständig oder enthält Verknüpfungen, wo Ordner hingehören\. Bitte nimm einen anderen Stand\.$/u,
    )
    expect(existsSync(join(options.dataDir, 'wiederherstellung-laeuft'))).toBe(
      true,
    )
  })

  it('adds the empty-installation hint to an absent archive prefix only', async () => {
    const { options, destination, manifest, manifestPath } = await fixture()
    const prefix = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'].find(
      (value) =>
        !existsSync(join(options.source, 'postfuchs-sicherung/objekte', value)),
    )!
    manifest.files[0]!.sha256 = prefix.repeat(32)
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const result = restoreCommand(options.source, destination)()
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(
      'Die Sicherung ist unvollständig oder enthält Verknüpfungen, wo Ordner hingehören. Bitte nimm einen anderen Stand. Zum Auslassen brauchst du eine leere Installation: Leere zuerst den Archiv- und den Datenordner, auch die Reste dieses abgebrochenen Versuchs, und nimm dann --beschaedigte-auslassen.\n',
    )
    expect(existsSync(join(options.dataDir, 'wiederherstellung-laeuft'))).toBe(
      true,
    )
  })

  it('adds only the empty-installation hint to a missing archive object error', async () => {
    const { options, destination, objects } = await fixture()
    rmSync(objects.get(page)!)
    const result = restoreCommand(options.source, destination)()
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(
      'Eine Datei der Sicherung fehlt. Bitte nimm einen anderen Stand. Zum Auslassen brauchst du eine leere Installation: Leere zuerst den Archiv- und den Datenordner, auch die Reste dieses abgebrochenen Versuchs, und nimm dann --beschaedigte-auslassen.\n',
    )
    expect(existsSync(join(options.dataDir, 'wiederherstellung-laeuft'))).toBe(
      true,
    )
  })

  it('reports a skipped page and its letter on stdout, without letter content', async () => {
    const { options, destination, objects } = await fixture()
    rmSync(objects.get(page)!)
    const command = restoreCommand(options.source, destination)
    expect(
      command('--ueberschreiben', '--beschaedigte-auslassen'),
    ).toMatchObject({
      status: 1,
      stderr: expect.stringContaining('leere Installation'),
    })
    expect(existsSync(options.archiveDir)).toBe(false)
    expect(existsSync(options.dataDir)).toBe(false)
    const result = command('--beschaedigte-auslassen')
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout.split('\n')[0]).toBe(
      'Vorprüfung: 1 Archivdatei wird ausgelassen.',
    )
    expect(result.stdout).toContain('1 Archivdatei ausgelassen')
    expect(result.stdout).toContain(page)
    expect(result.stdout).toContain(
      'Brief 1 · Lesewerkstatt · 2026-11-18 · Einladung',
    )
    expect(result.stdout).not.toContain('Vertraulicher Briefinhalt')
  })

  it('keeps the previous database and already published files on a mid-run failure', async () => {
    const { options, objects } = await fixture()
    putFile(
      options.dataDir,
      'postfuchs.sqlite',
      Buffer.from('vorige Datenbank'),
    )
    await expect(
      restoreBackup({
        ...options,
        overwrite: true,
        onProgress(done) {
          if (done === 1) rmSync(objects.get(original)!)
        },
      }),
    ).rejects.toThrow('Eine Datei der Sicherung fehlt')
    expect(readFileSync(join(options.archiveDir, ocr), 'utf8')).toBe(
      '%PDF-1.4 durchsuchbar A',
    )
    expect(
      readFileSync(join(options.dataDir, 'postfuchs.sqlite'), 'utf8'),
    ).toBe('vorige Datenbank')
    expect(existsSync(join(options.dataDir, 'wiederherstellung-laeuft'))).toBe(
      false,
    )
    expect(existsSync(join(options.archiveDir, original))).toBe(false)
  })

  it('aborts on a source link even when the linked bytes are correct', async () => {
    const { options, objects } = await fixture()
    const path = objects.get(original)!
    const elsewhere = join(tempFolder('postfuchs-anderswo-'), 'brief')
    writeFileSync(elsewhere, readFileSync(path))
    rmSync(path)
    symlinkSync(elsewhere, path)
    await expect(restoreBackup(options)).rejects.toThrow(
      'lässt sich nicht lesen',
    )
    expect(existsSync(join(options.dataDir, 'postfuchs.sqlite'))).toBe(false)
  })
})

describe('reading back copies on the NAS', () => {
  const hash =
    '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
  const original = `2026/11/${hash}/original.pdf`
  const object = `postfuchs-sicherung/objekte/8f/${hash}`
  const corrupted = '%PDF-1.4 Erfundener Brief X, privat'
  const obsolete =
    '09507d7daba2dfafd38af98f1dd4a51cfd23e5e288b1cfc9242daeb0542c1d33'
  const oldDatabase =
    'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

  it.each([
    [null, '0'],
    ['9', 'a'],
    ['f', '0'],
    ['x', '0'],
  ])(
    'checks the prefix after %s: %s',
    (previous, expected) => expect(nextReadBackPrefix(previous)).toBe(expected),
    2_000,
  )

  it('publishes the stand even when the read-back prefix is invalid', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z', {
      readBack: { prefix: '8f', damaged: new Set() },
    })
    expect(standsOf(target)).toEqual(['2026-11-23T03-00-00Z'])
    expect(result.readBack).toEqual({
      prefix: '8f',
      damagedCopies: 0,
      repairedCopies: 0,
      damaged: [],
      completed: false,
      aborted: false,
      error: 'failed',
    })
  }, 5_000)

  it('completes when a successful checksum breaks a sequence of read errors', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    const extras = [675, 140, 387, 1309].map((number) => {
      const content = Buffer.from(`Erfundene Anlage ${number}`)
      putFile(
        context.config.archiveDir,
        `2026/11/anlage-${number}.pdf`,
        content,
      )
      return sha256(content)
    })
    const order = new Map([...extras, hash].map((name, index) => [name, index]))
    const failing = new Set([extras[0], extras[1], extras[3]])
    await backup('2026-11-22T03:00:00.000Z')
    rmSync(join(context.config.archiveDir, original))
    writeFileSync(join(target, object), corrupted)
    const result = await backup('2026-11-23T03:00:00.000Z', {
      keepDays: 1,
      readBack: { prefix: '8', damaged: new Set() },
      session: (session) => ({
        ...session,
        async list(path) {
          const entries = await session.list(path)
          if (path !== 'postfuchs-sicherung/objekte/8f') return entries
          return entries?.sort(
            (a, b) =>
              (order.get(a.name) ?? order.size) -
              (order.get(b.name) ?? order.size),
          )
        },
        async checksum(path, size, signal) {
          if (failing.has(path.slice(path.lastIndexOf('/') + 1)))
            throw new BackupError('timeout')
          return session.checksum(path, size, signal)
        },
      }),
    })
    expect(result.readBack).toEqual({
      prefix: '8',
      damagedCopies: 1,
      repairedCopies: 0,
      damaged: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      completed: true,
      aborted: false,
    })
  }, 5_000)

  it('stops after three unreadable objects across different folders', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    // These four files have hashes starting with 89, 86, 80 and 81.
    for (const number of [1, 12, 25, 36])
      putFile(
        context.config.archiveDir,
        `2026/11/anlage-${number}.pdf`,
        Buffer.from(`Erfundene Anlage ${number}`),
      )
    const checksum = vi.fn(async () => {
      throw new BackupError('unreachable')
    })
    const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z', {
      readBack: { prefix: '8', damaged: new Set() },
      session: (session) => ({
        ...session,
        async list(path) {
          const entries = await session.list(path)
          if (path === 'postfuchs-sicherung/objekte')
            return entries?.sort((a, b) => a.name.localeCompare(b.name))
          // Select the archive objects of this test even if the database
          // copy lands in one of the same folders.
          if (path.startsWith('postfuchs-sicherung/objekte/8'))
            return entries?.filter(
              (entry) => entry.size === 19 || entry.size === 18,
            )
          return entries
        },
        checksum,
      }),
    })

    expect(result.readBack).toMatchObject({
      prefix: '8',
      completed: false,
      aborted: false,
      error: 'unreachable',
    })
    expect(checksum).toHaveBeenCalledTimes(3)
    expect(checksum).toHaveBeenNthCalledWith(
      1,
      'postfuchs-sicherung/objekte/80/80b89c3478c6123ce42a3513098531be5ee4b758490ed331a0e0a16027fb1f7a',
      19,
      undefined,
    )
    expect(checksum).toHaveBeenNthCalledWith(
      2,
      'postfuchs-sicherung/objekte/81/81928f6bafd8ec0cd43aab0f94596a47d25a9091339dd1490e99ce31977d923b',
      19,
      undefined,
    )
    expect(checksum).toHaveBeenNthCalledWith(
      3,
      'postfuchs-sicherung/objekte/86/86fe945261e0adabdda2dea9b18e38cae3426df1762f880d7f5a71bb21f55530',
      19,
      undefined,
    )
  }, 5_000)

  it('keeps exactly the same stand and objects with or without findings', async () => {
    const context = source()
    for (const path of Object.keys(initialFiles))
      if (path !== original) rmSync(join(context.config.archiveDir, path))
    const olderFile = '2026/11/frueher.pdf'
    putFile(
      context.config.archiveDir,
      olderFile,
      Buffer.from('Frühere Fassung'),
    )

    // A small fixed SQLite image gives all scenarios the same database
    // object, independently of the archive hash cache and migrations.
    const snapshot = new Database(':memory:')
    onTestFinished(() => {
      snapshot.close()
    })
    snapshot.exec(
      'PRAGMA page_size = 4096; CREATE TABLE document (original_path TEXT, purge_started_at TEXT)',
    )
    snapshot
      .prepare('INSERT INTO document (original_path) VALUES (?)')
      .run(original)
    const scenarios = [
      { prefix: '8', damaged: [], found: 1, remaining: [hash] },
      { prefix: '7', damaged: [], found: 0, remaining: [] },
      {
        prefix: '8',
        damaged: [hash, obsolete, oldDatabase],
        found: 0,
        remaining: [hash],
      },
      {
        prefix: '7',
        damaged: [hash, obsolete, oldDatabase],
        found: 0,
        remaining: [hash],
      },
    ]
    const targets = []
    for (const scenario of scenarios) {
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf({ ...context, sqlite: snapshot }, target)
      await backup('2026-11-21T03:00:00.000Z')
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)
      putFile(
        target,
        `postfuchs-sicherung/objekte/ee/${oldDatabase}`,
        Buffer.from('Veraltete Datenbank'),
      )
      targets.push({ ...scenario, target, backup })
    }
    rmSync(join(context.config.archiveDir, original))
    rmSync(join(context.config.archiveDir, olderFile))

    const manifests = new Set<string>()
    for (const {
      prefix,
      damaged,
      found,
      remaining,
      target,
      backup,
    } of targets) {
      const result = await backup('2026-11-23T03:00:00.000Z', {
        keepDays: 1,
        readBack: { prefix, damaged: new Set(damaged) },
      })
      expect(result.readBack).toMatchObject({
        damagedCopies: found,
        repairedCopies: 0,
        damaged: remaining,
      })
      expect(standsOf(target)).toEqual(['2026-11-23T03-00-00Z'])
      const manifest = readFileSync(
        join(
          target,
          'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
        ),
        'utf8',
      )
      expect(manifest).toContain(
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      )
      expect(manifest).not.toContain(
        '09507d7daba2dfafd38af98f1dd4a51cfd23e5e288b1cfc9242daeb0542c1d33',
      )
      expect(manifest).not.toContain(
        'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      )
      manifests.add(manifest)
      expect(objectsOf(target)).toEqual([
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        'ef09a73096fbf3e9389f8836f6e1a7c78009399af604d6dbabe2da6002fc0039',
      ])
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        '%PDF-1.4 Erfundener Brief X, privat',
      )
    }
    expect(manifests.size).toBe(1)
  }, 10_000)

  it.each([
    { state: 'read denied', checks: 1 },
    { state: 'hidden', checks: 0 },
    { state: 'missing size', checks: 0 },
    { state: 'size error', checks: 0 },
    { state: 'folder', checks: 0 },
    { state: 'deleted', checks: 0 },
  ])(
    'keeps a referenced finding without listing its folder outside the prefix ($state)',
    async ({ state, checks }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      rmSync(join(context.config.archiveDir, original))
      context.db.delete(documents).run()
      if (state === 'deleted' || state === 'folder')
        rmSync(join(target, object))
      if (state === 'folder') mkdirSync(join(target, object))
      if (state !== 'deleted' && state !== 'folder')
        writeFileSync(join(target, object), corrupted)
      const listed = vi.fn()
      const measured = vi.fn()
      const checked = vi.fn()
      let rootListings = 0
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async list(path) {
            if (path === 'postfuchs-sicherung/objekte') rootListings += 1
            if (path !== 'postfuchs-sicherung/objekte/8f')
              return session.list(path)
            if (rootListings >= 2) listed()
            const entries = await session.list(path)
            return state === 'hidden'
              ? entries?.filter(({ name }) => name !== hash)
              : entries
          },
          async fileSize(path) {
            if (path === object) {
              measured()
              if (state === 'hidden' || state === 'missing size')
                return undefined
              if (state === 'size error') throw new BackupError('failed')
            }
            return session.fileSize(path)
          },
          async checksum(path, size, signal) {
            if (path === object) {
              checked(size)
              if (state === 'read denied')
                throw new BackupError('target-not-writable')
            }
            return session.checksum(path, size, signal)
          },
        }),
      })
      expect(result.readBack).toMatchObject({
        damagedCopies: 0,
        repairedCopies: 0,
        damaged: [
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        ],
      })
      expect(standsOf(target)).toEqual([
        '2026-11-22T03-00-00Z',
        '2026-11-23T03-00-00Z',
      ])
      expect(rootListings).toBe(2)
      expect(listed).not.toHaveBeenCalled()
      expect(measured).toHaveBeenCalledOnce()
      expect(checked).toHaveBeenCalledTimes(checks)
      if (checks === 1) expect(checked).toHaveBeenCalledWith(35)
    },
    5_000,
  )

  it.each(['prefix is not a folder', 'root listing fails'] as const)(
    'keeps a finding outside the prefix without reading its intact copy (%s)',
    async (state) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      // Without its original here the finding is not checked before
      // publishing (#101); the new stand takes the copy over from the old one.
      rmSync(join(context.config.archiveDir, original))
      const listForReadBack = vi.fn(async (session: TargetSession) => {
        if (state === 'root listing fails') throw new BackupError('failed')
        return (await session.list('postfuchs-sicherung/objekte'))?.map(
          (entry) =>
            entry.name === '8f' ? { ...entry, kind: 'other' as const } : entry,
        )
      })
      const checked = vi.fn()
      let rootListings = 0
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async list(path) {
            if (path === 'postfuchs-sicherung/objekte' && ++rootListings > 1)
              return listForReadBack(session)
            return session.list(path)
          },
          async checksum(path, size, signal) {
            if (path === object) checked()
            return session.checksum(path, size, signal)
          },
        }),
      })

      expect(listForReadBack).toHaveBeenCalledOnce()
      expect(checked).not.toHaveBeenCalled()
      expect(result.readBack).toMatchObject({
        damaged: [
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        ],
      })
      if (state === 'root listing fails')
        expect(result.readBack).toMatchObject({
          completed: false,
          error: 'failed',
        })
    },
    5_000,
  )

  it.each([
    { state: 'intact again', uploads: 0 },
    { state: 'uploaded again', uploads: 1 },
  ])(
    'clears a finding after verifying the full copy outside the prefix ($state)',
    async ({ state, uploads }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)
      if (state === 'intact again') {
        rmSync(join(context.config.archiveDir, original))
        writeFileSync(join(target, object), letterB)
      } else {
        rmSync(join(target, object))
      }

      const checked = vi.fn()
      const written = vi.fn()
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async checksum(path, size, signal) {
            const checksum = await session.checksum(path, size, signal)
            if (path === object) checked(size, checksum)
            return checksum
          },
          async fileSize(path) {
            if (path === object) return undefined
            return session.fileSize(path)
          },
          async writeFile(path, temporary, content) {
            if (path === object) written()
            return session.writeFile(path, temporary, content)
          },
        }),
      })

      expect(result.readBack).toMatchObject({
        damagedCopies: 0,
        repairedCopies: 0,
        damaged: [],
      })
      expect(checked).toHaveBeenCalledExactlyOnceWith(
        35,
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      )
      expect(written).toHaveBeenCalledTimes(uploads)
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        '%PDF-1.4 Erfundener Brief B, privat',
      )
    },
    5_000,
  )

  it.each([
    {
      state: 'complete',
      remaining: [],
      stands: ['2026-11-22T03-00-00Z', '2026-11-23T03-00-00Z'],
    },
    {
      state: 'unreadable retained manifest',
      remaining: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      stands: [
        '2026-11-21T03-00-00Z',
        '2026-11-22T03-00-00Z',
        '2026-11-23T03-00-00Z',
      ],
    },
    {
      state: 'stand published during pruning',
      remaining: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      stands: [
        '2026-11-22T03-00-00Z',
        '2026-11-23T03-00-00Z',
        '2026-11-23T03-00-30Z',
      ],
    },
    {
      state: 'stand published during object pruning',
      remaining: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      stands: [
        '2026-11-22T03-00-00Z',
        '2026-11-23T03-00-00Z',
        '2026-11-23T03-00-30Z',
      ],
    },
    {
      state: 'unfinished stand added during object pruning',
      remaining: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      stands: [
        '.unfertig-2026-11-23T03-00-30Z',
        '2026-11-22T03-00-00Z',
        '2026-11-23T03-00-00Z',
      ],
    },
    {
      state: 'final stand listing fails',
      remaining: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      stands: ['2026-11-22T03-00-00Z', '2026-11-23T03-00-00Z'],
    },
  ])(
    'requires a complete reference check to clear a finding during pruning ($state)',
    async ({ state, remaining, stands }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-21T03:00:00.000Z')
      rmSync(join(context.config.archiveDir, original))
      context.db.delete(documents).run()
      writeFileSync(join(target, object), corrupted)
      await backup('2026-11-22T03:00:00.000Z')
      const saved = readFileSync(
        join(
          target,
          'postfuchs-sicherung/staende/2026-11-21T03-00-00Z/manifest.json',
        ),
        'utf8',
      )
      function publish(folder: string) {
        putFile(
          target,
          `postfuchs-sicherung/staende/${folder}/manifest.json`,
          Buffer.from(
            saved.replace('2026-11-21T03-00-00Z', '2026-11-23T03-00-30Z'),
          ),
        )
      }
      let standListings = 0
      let pruningObjects = false
      const failListing = vi.fn(() => {
        throw new BackupError('failed')
      })
      const result = await backup('2026-11-23T03:00:00.000Z', {
        keepDays: 2,
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async list(path) {
            if (path === 'postfuchs-sicherung/staende') {
              standListings += 1
              // The run lists once, pruning reads the list twice, lists
              // again after removing stands, and once more at the end.
              if (
                standListings === 4 &&
                state === 'stand published during pruning'
              )
                publish('2026-11-23T03-00-30Z')
              if (standListings === 5 && state === 'final stand listing fails')
                failListing()
            }
            if (path === 'postfuchs-sicherung/objekte') pruningObjects = true
            if (pruningObjects && path === 'postfuchs-sicherung/objekte/8f') {
              if (state === 'stand published during object pruning')
                publish('2026-11-23T03-00-30Z')
              if (state === 'unfinished stand added during object pruning')
                publish('.unfertig-2026-11-23T03-00-30Z')
            }
            return session.list(path)
          },
          async readFile(path, maxBytes) {
            if (
              state === 'unreadable retained manifest' &&
              path ===
                'postfuchs-sicherung/staende/2026-11-22T03-00-00Z/manifest.json'
            )
              throw new BackupError('target-not-writable')
            return session.readFile(path, maxBytes)
          },
        }),
      })

      if (state === 'final stand listing fails')
        expect(failListing).toHaveBeenCalledOnce()
      expect(result.readBack).toMatchObject({ damaged: remaining })
      expect(standsOf(target)).toEqual(stands)
      // A stand that appears before the objects are removed may list
      // them, so they stay.
      expect(existsSync(join(target, object))).toBe(
        state === 'unreadable retained manifest' ||
          state === 'stand published during pruning',
      )
    },
    5_000,
  )

  it.each([
    {
      known: false,
      unreadable: false,
      prefix: '8',
      damagedCopies: 1,
      checks: 2,
    },
    {
      known: true,
      unreadable: false,
      prefix: '7',
      damagedCopies: 0,
      checks: 2,
    },
    {
      known: true,
      unreadable: false,
      prefix: '8',
      damagedCopies: 0,
      checks: 2,
    },
    { known: true, unreadable: true, prefix: '8', damagedCopies: 0, checks: 2 },
  ])(
    'repairs from the archive and verifies the new copy (known: $known, unreadable: $unreadable)',
    async ({ known, unreadable, prefix, damagedCopies, checks }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)
      const checked = vi.fn()
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: {
          prefix,
          damaged: new Set(known ? [hash] : []),
        },
        session: (session) => ({
          ...session,
          async checksum(path, size, signal) {
            if (path === object) {
              checked()
              if (unreadable && checked.mock.calls.length === 1)
                throw new BackupError('unreachable')
            }
            return session.checksum(path, size, signal)
          },
        }),
      })
      expect(result.readBack).toMatchObject({
        damagedCopies,
        repairedCopies: 1,
        damaged: [],
      })
      expect(checked).toHaveBeenCalledTimes(checks)
      expect(result.uploadedFiles).toBe(1)
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        '%PDF-1.4 Erfundener Brief B, privat',
      )
    },
    5_000,
  )

  it.each(['7', '8'])(
    'repairs three known copies whose old bytes cannot be read (prefix %s)',
    async (prefix) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      const copies = (
        [
          [hash, '%PDF-1.4 Erfundener Brief B, privat'],
          [
            '8f4c0ab0c2c99fcb00b1c432b8597d9eceadc4cb93f0878c409c126beb08d883',
            'Erfundene Anlage 675',
          ],
          [
            '8f999a2aac33be8133b6bbc0d56cc6379e85e1eed9ed2b63312dcbc35f13c945',
            'Erfundene Anlage 140',
          ],
        ] as const
      ).map(([name, content]) => ({
        name,
        content,
        path: `postfuchs-sicherung/objekte/8f/${name}`,
      }))
      for (const number of [675, 140])
        putFile(
          context.config.archiveDir,
          `2026/11/anlage-${number}.pdf`,
          Buffer.from(`Erfundene Anlage ${number}`),
        )
      await backup('2026-11-22T03:00:00.000Z')
      const denied = new Set<string>()
      for (const { path, content } of copies) {
        writeFileSync(join(target, path), 'x'.repeat(content.length))
        denied.add(path)
      }

      const refused = vi.fn()
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix, damaged: new Set(copies.map(({ name }) => name)) },
        session: (session) => ({
          ...session,
          async checksum(path, size, signal) {
            if (denied.has(path)) {
              refused(path)
              throw new BackupError('unreachable')
            }
            return session.checksum(path, size, signal)
          },
          async replaceFile(path, temporary, content, signal) {
            const replaced = await session.replaceFile(
              path,
              temporary,
              content,
              signal,
            )
            if (replaced) denied.delete(path)
            return replaced
          },
        }),
      })

      expect(result.readBack).toMatchObject({
        damagedCopies: 0,
        repairedCopies: 3,
        damaged: [],
        completed: true,
      })
      expect(refused).toHaveBeenCalledTimes(3)
      for (const { path, content } of copies)
        expect(readFileSync(join(target, path), 'utf8')).toBe(content)
    },
    5_000,
  )

  it('replaces a known damaged copy before publishing the stand', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z')
    writeFileSync(join(target, object), corrupted)

    let copyAtPublication: string | undefined
    let published = false
    const replaced = vi.fn()
    const steps: string[] = []
    const result = await backup('2026-11-23T03:00:00.000Z', {
      readBack: { prefix: '8', damaged: new Set([hash]) },
      session: (session) => ({
        ...session,
        async rename(from, to) {
          if (to === 'postfuchs-sicherung/staende/2026-11-23T03-00-00Z') {
            copyAtPublication = readFileSync(join(target, object), 'utf8')
            published = true
          }
          return session.rename(from, to)
        },
        async replaceFile(path, temporary, content, signal) {
          replaced(path)
          return session.replaceFile(path, temporary, content, signal)
        },
        async checksum(path, size, signal) {
          if (path === object)
            steps.push(published ? 'read after' : 'read before')
          return session.checksum(path, size, signal)
        },
      }),
    })

    expect(copyAtPublication).toBe('%PDF-1.4 Erfundener Brief B, privat')
    expect(result).toMatchObject({
      files: 4,
      uploadedFiles: 1,
      readBack: {
        damagedCopies: 0,
        repairedCopies: 1,
        damaged: [],
        completed: true,
      },
    })
    expect(replaced).toHaveBeenCalledOnce()
    // The old copy and the new one, both before publishing; the read-back
    // leaves the replaced copy alone.
    expect(steps).toEqual(['read before', 'read before'])
  }, 5_000)

  it('repairs after publishing as before when the attempt before publishing fails', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z')
    writeFileSync(join(target, object), corrupted)

    let published = false
    const steps: string[] = []
    const result = await backup('2026-11-23T03:00:00.000Z', {
      readBack: { prefix: '8', damaged: new Set([hash]) },
      session: (session) => ({
        ...session,
        async rename(from, to) {
          await session.rename(from, to)
          if (to === 'postfuchs-sicherung/staende/2026-11-23T03-00-00Z')
            published = true
        },
        // E.g. room for the stand, but not for a temporary copy yet.
        async replaceFile(path, temporary, content, signal) {
          steps.push(published ? 'replace after' : 'replace before')
          if (!published) throw new BackupError('target-full')
          return session.replaceFile(path, temporary, content, signal)
        },
      }),
    })

    expect(steps).toEqual(['replace before', 'replace after'])
    expect(result.readBack).toMatchObject({
      damagedCopies: 0,
      repairedCopies: 1,
      damaged: [],
      completed: true,
    })
    expect(readFileSync(join(target, object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief B, privat',
    )
  }, 5_000)

  it.each(['reading the old copy', 'replacing it'] as const)(
    'ends the run as interrupted when the target reports an interruption while %s',
    async (step) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)

      const replaced = vi.fn()
      // No abort signal: only the target says the work was interrupted.
      await expect(
        backup('2026-11-23T03:00:00.000Z', {
          readBack: { prefix: '8', damaged: new Set([hash]) },
          session: (session) => ({
            ...session,
            async checksum(path, size, signal) {
              if (path === object && step === 'reading the old copy')
                throw new BackupError('interrupted')
              return session.checksum(path, size, signal)
            },
            async replaceFile() {
              replaced()
              throw new BackupError('interrupted')
            },
          }),
        }),
      ).rejects.toMatchObject({
        constructor: BackupError,
        kind: 'interrupted',
      })
      expect(replaced).toHaveBeenCalledTimes(
        step === 'reading the old copy' ? 0 : 1,
      )
      expect(standsOf(target)).not.toContain('2026-11-23T03-00-00Z')
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        '%PDF-1.4 Erfundener Brief X, privat',
      )
    },
    5_000,
  )

  it.each([
    // The step before publishing reads the old copy and tries to replace
    // it; as that fails, the read-back after publishing (prefix 8) reads and
    // tries once more, exactly as without the step.
    { failure: 'failed', replacements: 2, checks: 2, open: true },
    { failure: 'timeout', replacements: 2, checks: 2, open: true },
    {
      failure: 'replacement unsupported',
      replacements: 2,
      checks: 2,
      open: true,
    },
    // Replaced, but the verification read is wrong: the read-back reads
    // the (actually intact) copy again and drops the finding.
    { failure: 'wrong checksum', replacements: 1, checks: 3, open: false },
    // No source left: neither attempt can write; both read the old copy.
    { failure: 'archive file missing', replacements: 0, checks: 2, open: true },
  ] as const)(
    'publishes as before when a known damaged copy cannot be replaced ($failure)',
    async ({ failure, replacements, checks, open }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)

      const replaced = vi.fn()
      let checked = 0
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '8', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async replaceFile(path, temporary, content, signal) {
            replaced(path)
            if (failure === 'failed' || failure === 'timeout')
              throw new BackupError(failure)
            if (failure === 'replacement unsupported') return false
            return session.replaceFile(path, temporary, content, signal)
          },
          async checksum(path, size, signal) {
            if (path === object) {
              checked += 1
              if (checked === 1 && failure === 'archive file missing')
                rmSync(join(context.config.archiveDir, original))
              if (checked === 2 && failure === 'wrong checksum')
                return '0'.repeat(64)
            }
            return session.checksum(path, size, signal)
          },
        }),
      })

      expect(result).toMatchObject({
        stand: '2026-11-23T03-00-00Z',
        files: 4,
        uploadedFiles: 1,
        readBack: {
          damaged: open
            ? [
                '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
              ]
            : [],
          repairedCopies: 0,
        },
      })
      expect(
        statSync(
          join(
            target,
            'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
          ),
        ).isFile(),
      ).toBe(true)
      expect(replaced).toHaveBeenCalledTimes(replacements)
      expect(checked).toBe(checks)
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        failure === 'wrong checksum'
          ? '%PDF-1.4 Erfundener Brief B, privat'
          : '%PDF-1.4 Erfundener Brief X, privat',
      )
    },
    5_000,
  )

  it('reads nothing before publishing where the target cannot replace a copy safely', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z')
    writeFileSync(join(target, object), corrupted)

    let published = false
    const steps: string[] = []
    const result = await backup('2026-11-23T03:00:00.000Z', {
      readBack: { prefix: '8', damaged: new Set([hash]) },
      // As WebDAV and FTP: the known damage is only reported.
      session: (session) => ({
        ...session,
        canReplace: false,
        async rename(from, to) {
          await session.rename(from, to)
          if (to === 'postfuchs-sicherung/staende/2026-11-23T03-00-00Z')
            published = true
        },
        async replaceFile() {
          steps.push(published ? 'replace after' : 'replace before')
          return false
        },
        async checksum(path, size, signal) {
          if (path === object)
            steps.push(published ? 'read after' : 'read before')
          return session.checksum(path, size, signal)
        },
      }),
    })

    expect(steps).toEqual(['read after', 'replace after'])
    expect(result.readBack).toMatchObject({
      repairedCopies: 0,
      damaged: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      completed: true,
    })
    expect(readFileSync(join(target, object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief X, privat',
    )
  }, 5_000)

  it('leaves the old copy and no stand when interrupted while replacing it', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z')
    const manifest = join(
      target,
      'postfuchs-sicherung/staende/2026-11-22T03-00-00Z/manifest.json',
    )
    const previousManifest = readFileSync(manifest)
    writeFileSync(join(target, object), corrupted)

    const controller = new AbortController()
    await expect(
      backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '8', damaged: new Set([hash]) },
        signal: controller.signal,
        session: (session) => ({
          ...session,
          async replaceFile(path, temporary, content, signal) {
            let started = false
            const partial = new Readable({
              read() {
                if (started) return
                started = true
                content.once('data', (chunk: Buffer) => {
                  this.push(chunk.subarray(0, 8))
                  setImmediate(() => controller.abort())
                })
              },
            })
            try {
              return await session.replaceFile(path, temporary, partial, signal)
            } finally {
              partial.destroy()
            }
          },
        }),
      }),
    ).rejects.toMatchObject({
      constructor: BackupError,
      kind: 'interrupted',
    })

    expect(readFileSync(join(target, object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief X, privat',
    )
    expect(standsOf(target)).not.toContain('2026-11-23T03-00-00Z')
    expect(readFileSync(manifest)).toEqual(previousManifest)
    const objects = join(target, 'postfuchs-sicherung/objekte/8f')
    const entries = readdirSync(objects)
    expect(entries).toContain(
      '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
    )
    // At most the temporary file of the interrupted replacement is left.
    const temporary = entries.filter((name) => name.startsWith('.tmp-'))
    expect(temporary.length).toBeLessThanOrEqual(1)
    for (const name of temporary)
      expect(name).toMatch(/^\.tmp-2026-11-23T03-00-00Z-/u)
    // Other objects of the runs may share this folder: the copies of the
    // database have a checksum that differs from run to run. Each must be a
    // complete object named after its content, so a finished replacement
    // left under another name (it would hold letter B) still shows up.
    for (const name of entries) {
      if (name === hash || name.startsWith('.tmp-')) continue
      expect(
        createHash('sha256')
          .update(readFileSync(join(objects, name)))
          .digest('hex'),
      ).toBe(name)
    }

    const result = await backup('2026-11-24T03:00:00.000Z', {
      readBack: { prefix: '8', damaged: new Set([hash]) },
      ownUnfinished: new Set(['2026-11-23T03-00-00Z']),
    })
    expect(result.readBack).toMatchObject({ repairedCopies: 1 })
    expect(readFileSync(join(target, object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief B, privat',
    )
    expect(
      readdirSync(objects).filter((name) => name.startsWith('.tmp-')),
    ).toEqual([])
  }, 5_000)

  it.each([
    { failure: 'first source missing', repaired: 1, writes: 1 },
    { failure: 'last source missing', repaired: 1, writes: 1 },
    { failure: 'first source changed', repaired: 1, writes: 2 },
    // One attempt before publishing, one in the read-back as before.
    { failure: 'target write failed', repaired: 0, writes: 2 },
    { failure: 'replacement unsupported', repaired: 0, writes: 2 },
  ])(
    'repairs from duplicate archive files when possible ($failure)',
    async ({ failure, repaired, writes }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      const first = '2026/10/weitere-fassung.pdf'
      putFile(context.config.archiveDir, first, letterB)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)
      const attempted = vi.fn()
      let changed = 0
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          // The first read of the damaged copy happens after the archive was
          // read for the stand and before the copy is replaced (#101).
          async checksum(path, size, signal) {
            if (path === object && !changed++) {
              if (failure === 'first source missing')
                rmSync(join(context.config.archiveDir, first))
              if (failure === 'last source missing')
                rmSync(join(context.config.archiveDir, original))
              if (failure === 'first source changed')
                writeFileSync(join(context.config.archiveDir, first), corrupted)
            }
            return session.checksum(path, size, signal)
          },
          async replaceFile(path, temporary, content, signal) {
            attempted(path)
            if (failure === 'target write failed')
              throw new BackupError('target-missing')
            if (failure === 'replacement unsupported') return false
            return session.replaceFile(path, temporary, content, signal)
          },
        }),
      })
      expect(result.readBack).toMatchObject({
        repairedCopies: repaired,
        damaged: repaired
          ? []
          : [
              '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
            ],
      })
      expect(attempted).toHaveBeenCalledTimes(writes)
      expect(readFileSync(join(target, object), 'utf8')).toBe(
        repaired
          ? '%PDF-1.4 Erfundener Brief B, privat'
          : '%PDF-1.4 Erfundener Brief X, privat',
      )
    },
    5_000,
  )

  it('does not use another damaged original with the right bytes as a repair source', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z')
    rmSync(join(context.config.archiveDir, original))
    writeFileSync(
      join(
        context.config.archiveDir,
        '2026/10/54aaf9dcc43aae914660149f9062e64d5444bf31070051bbe357edcf7ba2dde6/original.pdf',
      ),
      '%PDF-1.4 Erfundener Brief B, privat',
    )
    writeFileSync(join(target, object), corrupted)
    const result = await backup('2026-11-23T03:00:00.000Z', {
      keepDays: 1,
      readBack: { prefix: '8', damaged: new Set() },
    })
    expect(result.readBack).toEqual({
      prefix: '8',
      damagedCopies: 1,
      repairedCopies: 0,
      damaged: [
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      completed: true,
      aborted: false,
    })
    expect(readFileSync(join(target, object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief X, privat',
    )
  }, 5_000)

  it.each(['source', 'verification', 'checksum mismatch'] as const)(
    'keeps the finding when the %s fails',
    async (failure) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-22T03:00:00.000Z')
      writeFileSync(join(target, object), corrupted)
      const result = await backup('2026-11-23T03:00:00.000Z', {
        readBack: { prefix: '7', damaged: new Set([hash]) },
        session: (session) => ({
          ...session,
          async replaceFile(path, temporary, content, signal) {
            if (failure === 'source') {
              // The source changes after hashing, before its stream is read.
              writeFileSync(
                join(context.config.archiveDir, original),
                '%PDF-1.4 Erfundener Brief Z, privat',
              )
            }
            return session.replaceFile(path, temporary, content, signal)
          },
          async checksum(path, size, signal) {
            if (failure === 'verification' && path === object)
              throw new BackupError('failed')
            if (failure === 'checksum mismatch' && path === object) {
              await session.checksum(path, size, signal)
              return '54aaf9dcc43aae914660149f9062e64d5444bf31070051bbe357edcf7ba2dde6'
            }
            return session.checksum(path, size, signal)
          },
        }),
      })
      expect(result.readBack).toMatchObject({
        damagedCopies: 0,
        repairedCopies: 0,
        damaged: [
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        ],
      })
      if (failure === 'source')
        expect(readFileSync(join(target, object), 'utf8')).toBe(
          '%PDF-1.4 Erfundener Brief X, privat',
        )
      else
        expect(readFileSync(join(target, object), 'utf8')).toBe(
          '%PDF-1.4 Erfundener Brief B, privat',
        )
    },
    5_000,
  )
})

describe('a backup run', () => {
  it.each([
    {
      days: 7,
      expected: [
        '2026-11-29T03-00-00Z',
        '2026-11-30T03-00-00Z',
        '2026-12-01T03-00-00Z',
        '2026-12-02T03-00-00Z',
        '2026-12-03T03-00-00Z',
        '2026-12-04T03-00-00Z',
        '2026-12-05T03-00-00Z',
        '2026-12-06T03-00-00Z',
      ],
    },
    {
      days: 14,
      expected: [
        '2026-11-23T03-00-00Z',
        '2026-11-24T03-00-00Z',
        '2026-11-25T03-00-00Z',
        '2026-11-26T03-00-00Z',
        '2026-11-27T03-00-00Z',
        '2026-11-28T03-00-00Z',
        '2026-11-29T03-00-00Z',
        '2026-11-30T03-00-00Z',
        '2026-12-01T03-00-00Z',
        '2026-12-02T03-00-00Z',
        '2026-12-03T03-00-00Z',
        '2026-12-04T03-00-00Z',
        '2026-12-05T03-00-00Z',
        '2026-12-06T03-00-00Z',
      ],
    },
  ])(
    'keeps tiered stands after 14 daily runs with $days days',
    async ({ days, expected }) => {
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(source(), target)
      const retention = { days, weeks: 4, months: 12, years: 3 }
      const at = new Date('2026-11-23T03:00:00.000Z')
      for (let day = 0; day < 14; day++) {
        await backup(at.toISOString(), { retention })
        at.setUTCDate(at.getUTCDate() + 1)
      }
      expect(standsOf(target)).toEqual(expected)
    },
  )

  it('counts days in the server time zone, not in UTC', async () => {
    // 23:30 UTC on 22 November is 00:30 on 23 November in Berlin, the
    // default time zone: both stands belong to the same day there.
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(source(), target)
    const retention = { days: 1, weeks: 0, months: 0, years: 0 }
    await backup('2026-11-22T22:30:00.000Z', { retention })
    await backup('2026-11-22T23:30:00.000Z', { retention })
    await backup('2026-11-23T03:00:00.000Z', { retention })
    expect(standsOf(target)).toEqual([
      '2026-11-22T23-30-00Z',
      '2026-11-23T03-00-00Z',
    ])
  })

  it('keeps every stand and object while a stand is dated in the future', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    const retention = { days: 1, weeks: 0, months: 0, years: 0 }
    await backup('2026-11-22T03:00:00.000Z', { retention })
    const stands = join(target, 'postfuchs-sicherung/staende')
    const future = join(stands, '2036-01-01T00-00-00Z')
    cpSync(join(stands, '2026-11-22T03-00-00Z'), future, { recursive: true })
    const previousObjects = objectsOf(target)
    expect(previousObjects).toHaveLength(5)

    // Letter B is gone from the source, so only the old stands still hold it.
    const hash =
      '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
    rmSync(join(context.config.archiveDir, '2026/11', hash), {
      recursive: true,
    })
    context.sqlite.prepare('DELETE FROM document').run()
    const held = await backup('2026-11-23T03:00:00.000Z', { retention })
    expect(held).toMatchObject({ pruneHeld: 'clock', pruneFailed: false })
    expect(standsOf(target)).toEqual([
      '2026-11-22T03-00-00Z',
      '2026-11-23T03-00-00Z',
      '2036-01-01T00-00-00Z',
    ])
    const remainingObjects = new Set(objectsOf(target))
    expect(
      previousObjects.filter((object) => !remainingObjects.has(object)),
    ).toEqual([])

    rmSync(future, { recursive: true })
    const resumed = await backup('2026-11-24T03:00:00.000Z', { retention })
    expect(resumed).toMatchObject({ pruneHeld: null, pruneFailed: false })
    expect(standsOf(target)).toEqual(['2026-11-24T03-00-00Z'])
    expect(objectsOf(target)).not.toContain(
      '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
    )
  })

  it('writes each archive file once, named by its content, and names the stand only at the end', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    putFile(
      context.config.archiveDir,
      zoomCacheFile,
      Buffer.from([0xff, 0xd8, 0xff]),
    )

    const first = await backup('2026-11-23T03:00:00.000Z')
    expect(first).toEqual({
      stand: '2026-11-23T03-00-00Z',
      files: 4,
      // The four files and the database copy.
      uploadedFiles: 5,
      uploadedBytes: expect.any(Number) as number,
      skippedFiles: 0,
      pruneFailed: false,
      pruneHeld: null,
      pruneChecked: true,
      readBack: {
        prefix: '0',
        damagedCopies: 0,
        repairedCopies: 0,
        damaged: [],
        completed: true,
        aborted: false,
      },
    })
    expect(standsOf(target)).toEqual(['2026-11-23T03-00-00Z'])
    expect(existsSync(join(target, 'postfuchs-sicherung/LIESMICH.txt'))).toBe(
      true,
    )
    const objects = objectsOf(target)
    for (const content of Object.values(initialFiles))
      expect(objects).toContain(sha256(content))
    expect(
      readFileSync(
        join(
          target,
          'postfuchs-sicherung/objekte',
          sha256(letterA).slice(0, 2),
          sha256(letterA),
        ),
      ),
    ).toEqual(letterA)
    const manifest = JSON.parse(
      readFileSync(
        join(
          target,
          'postfuchs-sicherung/staende/2026-11-23T03-00-00Z/manifest.json',
        ),
        'utf8',
      ),
    ) as { files: { path: string; sha256: string; size: number }[] }
    expect(manifest.files.map(({ path }) => path)).not.toContain(
      '.vorschau/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/seite-001.jpg',
    )
    expect(manifest.files).toContainEqual({
      path: `2026/11/${sha256(letterB)}/original.pdf`,
      sha256: sha256(letterB),
      size: letterB.length,
    })

    // Nothing new in the archive: only a new database copy goes up.
    const second = await backup('2026-11-24T03:00:00.000Z')
    expect(second).toMatchObject({ files: 4, uploadedFiles: 1 })
  })

  it('gives back the same letters and database after a backup taken while letters are being written', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    // Committed changes stay in the WAL file, as between checkpoints in
    // operation: a plain copy of postfuchs.sqlite would miss them (#72).
    context.sqlite.pragma('wal_autocheckpoint = 0')
    // A note of the private letter (#87): its search index comes along.
    context.sqlite
      .prepare(
        `INSERT INTO note (document_id, kind, text, occurred_at, created_at)
         SELECT id, 'notiz', 'Sicherungsprobe Gürteltier', '2026-11-20T09:00:00.000Z',
           '2026-11-20T09:00:00.000Z' FROM document`,
      )
      .run()
    // Enough pages that the online backup takes several steps.
    const insertTag = context.sqlite.prepare(
      'INSERT INTO tag (name) VALUES (?)',
    )
    context.sqlite.transaction(() => {
      for (let index = 0; index < 4000; index++)
        insertTag.run(`fuellung-${index}-${'x'.repeat(900)}`)
    })()
    // Every transaction writes two rows; a consistent copy has both or none.
    let written = 0
    let writing = true
    const pair = context.sqlite.transaction((index: number) => {
      insertTag.run(`paar-a-${index}`)
      insertTag.run(`paar-b-${index}`)
    })
    const writer = (async () => {
      while (writing && written < 100_000) {
        pair(written)
        written += 1
        await new Promise((resolve) => setImmediate(resolve))
      }
    })()
    const before = written
    const result = await runBackup({
      sqlite: context.sqlite,
      db: context.db,
      archiveDir: context.config.archiveDir,
      dataDir: context.config.dataDir,
      session: await folderSession(target),
      retention: { days: 14, weeks: 0, months: 0, years: 0 },
      loadReadBack: () => ({ prefix: '0', damaged: new Set() }),
      now: () => new Date('2026-11-23T03:00:00.000Z'),
    })
    writing = false
    await writer
    expect(written).toBeGreaterThan(before)

    const restoredEnvironment = tempEnvironment()
    const restored = await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(result.stand).toBe('2026-11-23T03-00-00Z')
    expect(restored).toMatchObject({ stand: '2026-11-23T03-00-00Z', files: 4 })

    // Every archive file, byte for byte.
    expect(archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)).toEqual(
      initialFiles,
    )
    const copy = new Database(
      join(restoredEnvironment.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite'),
      { readonly: true },
    )
    onTestFinished(() => {
      copy.close()
    })
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok')
    // The search finds the note in the copy (#87).
    expect(
      copy
        .prepare(
          `SELECT n.text FROM note n WHERE n.id IN
             (SELECT rowid FROM note_fts WHERE note_fts MATCH '"gürteltier"*')`,
        )
        .all(),
    ).toEqual([{ text: 'Sicherungsprobe Gürteltier' }])
    // Accounts and password hashes come along.
    expect(
      copy.prepare('SELECT username, password_hash FROM user_account').all(),
    ).toEqual([
      {
        username: 'anna',
        password_hash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
      },
    ])
    // The private letter is still private.
    expect(
      copy
        .prepare('SELECT source, analysis_status, original_path FROM document')
        .all(),
    ).toEqual([
      {
        source: 'privat',
        analysis_status: 'skipped',
        original_path: `2026/11/${sha256(letterB)}/original.pdf`,
      },
    ])
    // The pairs: complete and without gaps.
    const names = copy
      .prepare<[], { name: string }>(
        "SELECT name FROM tag WHERE name LIKE 'paar-%' ORDER BY id",
      )
      .all()
      .map(({ name }) => name)
    const count = names.length / 2
    expect(Number.isInteger(count)).toBe(true)
    // The first pair was written before the backup began.
    expect(count).toBeGreaterThan(0)
    expect(names).toEqual(
      Array.from({ length: count }, (_, index) => [
        `paar-a-${index}`,
        `paar-b-${index}`,
      ]).flat(),
    )
    expect(
      copy
        .prepare("SELECT count(*) AS n FROM tag WHERE name LIKE 'fuellung-%'")
        .get(),
    ).toEqual({ n: 4000 })
    // Every other table as it is in PostFuchs, apart from the backup's own
    // bookkeeping, the pairs written meanwhile and the full-text indexes of
    // letters and notes (#87), whose internal tables partly have no rowid.
    const tables = context.sqlite
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'backup_%' AND name NOT IN ('tag', 'sqlite_sequence') AND name NOT LIKE 'document_fts%' AND name NOT LIKE 'note_fts%'",
      )
      .all()
      .map(({ name }) => name)
    expect(tables).toContain('user_account')
    for (const table of tables) {
      const rows = (database: Database.Database) =>
        database.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()
      expect(rows(copy), table).toEqual(rows(context.sqlite))
    }

    // Permissions for the PostFuchs user only.
    const modeOf = (path: string) => statSync(path).mode & 0o777
    expect(
      modeOf(join(restoredEnvironment.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite')),
    ).toBe(0o600)
    const original = join(
      restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      `2026/10/${sha256(letterA)}/original.pdf`,
    )
    // Originals read-only, as the ingestion files them; other files 0600.
    expect(modeOf(original)).toBe(0o400)
    expect(
      modeOf(
        join(
          restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
          `2026/10/${sha256(letterA)}/durchsuchbar.pdf`,
        ),
      ),
    ).toBe(0o600)
    expect(modeOf(dirname(original))).toBe(0o700)
  })

  it('leaves the earlier stand intact when a run breaks off, and keeps what a young unfinished stand lists', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-23T03:00:00.000Z')

    const letterC = Buffer.from('%PDF-1.4 Erfundener Brief C')
    const pathC = `2026/11/${sha256(letterC)}/original.pdf`
    putFile(context.config.archiveDir, pathC, letterC)
    // Everything is written, but the stand never gets its name.
    await expect(
      backup('2026-11-23T04:00:00.000Z', {
        session: (session) => ({
          ...session,
          rename: () => Promise.reject(new BackupError('unreachable')),
        }),
      }),
    ).rejects.toMatchObject({ kind: 'unreachable' })
    expect(standsOf(target)).toEqual([
      '.unfertig-2026-11-23T04-00-00Z',
      '2026-11-23T03-00-00Z',
    ])
    expect(objectsOf(target)).toContain(sha256(letterC))

    // The earlier stand restores as it was.
    const restoredEnvironment = tempEnvironment()
    await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)).toEqual(
      initialFiles,
    )

    // Letter C is gone again; only the unfinished stand lists it. A run from
    // elsewhere might still be writing that stand: it stays, and so does C.
    rmSync(join(context.config.archiveDir, dirname(pathC)), { recursive: true })
    const whileUnfinished = await backup('2026-11-23T05:00:00.000Z', {
      readBack: { prefix: '7', damaged: new Set([absentHash]) },
    })
    expect(whileUnfinished.readBack).toMatchObject({ damaged: [absentHash] })
    expect(standsOf(target)).toEqual([
      '.unfertig-2026-11-23T04-00-00Z',
      '2026-11-23T03-00-00Z',
      '2026-11-23T05-00-00Z',
    ])
    expect(objectsOf(target)).toContain(sha256(letterC))

    // A day later it counts as abandoned: it goes, and C with it.
    const afterAbandonment = await backup('2026-11-24T05:00:01.000Z', {
      readBack: { prefix: '7', damaged: new Set([absentHash]) },
    })
    expect(afterAbandonment.readBack).toMatchObject({ damaged: [] })
    expect(standsOf(target)).toEqual([
      '2026-11-23T03-00-00Z',
      '2026-11-23T05-00-00Z',
      '2026-11-24T05-00-01Z',
    ])
    expect(objectsOf(target)).not.toContain(sha256(letterC))
    expect(objectsOf(target)).toContain(sha256(letterA))
  })

  it('does not let a folder with a name PostFuchs never gives stop the clean-up', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    mkdirSync(join(target, 'postfuchs-sicherung/staende/.unfertig-kopie'))
    // Letter B is deleted for good: files and row.
    rmSync(join(context.config.archiveDir, `2026/11/${sha256(letterB)}`), {
      recursive: true,
    })
    context.sqlite.prepare('DELETE FROM document').run()
    await backup('2026-11-23T03:00:00.000Z', { keepDays: 1 })
    expect(objectsOf(target)).not.toContain(sha256(letterB))
    // Someone else's folder stays as it is.
    expect(standsOf(target)).toEqual([
      '.unfertig-kopie',
      '2026-11-23T03-00-00Z',
    ])
  })

  it('removes no object while a run from elsewhere begins during the clean-up', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    // Letter B is deleted for good: files and row.
    rmSync(join(context.config.archiveDir, `2026/11/${sha256(letterB)}`), {
      recursive: true,
    })
    context.sqlite.prepare('DELETE FROM document').run()
    let standLists = 0
    const result = await backup('2026-11-23T03:00:00.000Z', {
      keepDays: 1,
      readBack: { prefix: '7', damaged: new Set([absentHash]) },
      session: (session) => ({
        ...session,
        async list(path) {
          // The third look at the stands is the clean-up's second one: a
          // run elsewhere has just begun.
          if (path === 'postfuchs-sicherung/staende' && ++standLists === 3)
            mkdirSync(
              join(
                target,
                'postfuchs-sicherung/staende/.unfertig-2026-11-23T03-00-30Z',
              ),
            )
          return session.list(path)
        },
      }),
    })
    expect(standLists).toBe(3)
    // Letter B is listed by no kept stand, but stays this time.
    expect(objectsOf(target)).toContain(sha256(letterB))
    expect(result.readBack).toMatchObject({ damaged: [absentHash] })
  })

  it('removes no older stand while a kept one has a damaged list', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 3 })
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 3 })
    writeFileSync(
      join(
        target,
        'postfuchs-sicherung/staende/2026-11-22T03-00-00Z/manifest.json',
      ),
      '{ beschädigt',
    )
    // Two are kept: the new one and the damaged one. The oldest may be the
    // last good stand, so it stays.
    await backup('2026-11-23T03:00:00.000Z', { keepDays: 2 })
    expect(standsOf(target)).toEqual([
      '2026-11-21T03-00-00Z',
      '2026-11-22T03-00-00Z',
      '2026-11-23T03-00-00Z',
    ])
  })

  it('removes an unfinished stand of its own at once', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await expect(
      backup('2026-11-23T04:00:00.000Z', {
        session: (session) => ({
          ...session,
          rename: () => Promise.reject(new BackupError('unreachable')),
        }),
      }),
    ).rejects.toBeInstanceOf(BackupError)
    await backup('2026-11-23T05:00:00.000Z', {
      ownUnfinished: new Set(['2026-11-23T04-00-00Z']),
    })
    expect(standsOf(target)).toEqual(['2026-11-23T05-00-00Z'])
  })

  it('keeps the newest stands and removes letters no kept stand lists', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 2 })
    // Letter B is deleted for good after the first run: its files and its
    // row are gone.
    rmSync(join(context.config.archiveDir, `2026/11/${sha256(letterB)}`), {
      recursive: true,
    })
    context.sqlite.prepare('DELETE FROM document').run()
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 2 })
    expect(objectsOf(target)).toContain(sha256(letterB))
    await backup('2026-11-23T03:00:00.000Z', { keepDays: 2 })
    expect(standsOf(target)).toEqual([
      '2026-11-22T03-00-00Z',
      '2026-11-23T03-00-00Z',
    ])
    const objects = objectsOf(target)
    expect(objects).not.toContain(sha256(letterB))
    expect(objects).toContain(sha256(letterA))
    // Two database copies, one per kept stand, and the two files of letter A.
    expect(objects).toHaveLength(4)
  })
})

describe('a backup run, when things go wrong', () => {
  it('leaves out files with names PostFuchs never gives, so the stand stays restorable', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    // A NAS or file manager put these there.
    putFile(
      context.config.archiveDir,
      '2026/11/@eaDir/Thumbs.db',
      Buffer.from('Vorschau'),
    )
    putFile(
      context.config.archiveDir,
      `2026/11/${sha256(letterB)}/Brief mit Leerzeichen.pdf`,
      Buffer.from('Kopie'),
    )
    const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    expect(result).toMatchObject({ files: 4, skippedFiles: 2 })
    const restoredEnvironment = tempEnvironment()
    await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)).toEqual(
      initialFiles,
    )
  })

  // root may read any folder, so the case cannot happen there.
  it.skipIf(process.getuid?.() === 0)(
    'leaves out a folder it may not read',
    async () => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const locked = join(context.config.archiveDir, '2026/11/@eaDir')
      mkdirSync(locked)
      chmodSync(locked, 0o000)
      onTestFinished(() => chmodSync(locked, 0o700))
      // Also a whole year folder it may not read.
      const lockedYear = join(context.config.archiveDir, '2025')
      mkdirSync(lockedYear)
      chmodSync(lockedYear, 0o000)
      onTestFinished(() => chmodSync(lockedYear, 0o700))
      const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z')
      expect(result).toMatchObject({ files: 4, skippedFiles: 2 })
    },
  )

  it('copies the database only while the reserve stays free', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await expect(
      runBackup({
        sqlite: context.sqlite,
        db: context.db,
        archiveDir: context.config.archiveDir,
        dataDir: context.config.dataDir,
        session: await folderSession(target),
        retention: { days: 14, weeks: 0, months: 0, years: 0 },
        loadReadBack: () => ({ prefix: '0', damaged: new Set() }),
        now: () => new Date('2026-11-23T03:00:00.000Z'),
        // Half a gigabyte free: less than the reserve of one gigabyte.
        freeBytes: async () => 500_000_000,
      }),
    ).rejects.toMatchObject({ kind: 'database-copy-failed' })
    expect(
      readdirSync(context.config.dataDir).filter((name) =>
        name.startsWith('.sicherung-'),
      ),
    ).toEqual([])
  })

  it('counts an original the database names but the stand lacks', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    // The row is there, the original not (its filing had not finished).
    context.db
      .insert(documents)
      .values({
        sha256: 'c'.repeat(64),
        source: 'scan',
        originalFileName: 'Unterwegs.pdf',
        originalPath: `2026/11/${'c'.repeat(64)}/original.pdf`,
        receivedAt: '2026-11-23 02:59:00',
        ocrStatus: 'pending',
      })
      .run()
    const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    expect(result).toMatchObject({ files: 4, skippedFiles: 1 })
    // Restoring the stand says that a letter is missing.
    const restoredEnvironment = tempEnvironment()
    const restored = await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(restored.missingOriginals).toBe(1)
  })

  it('never sends a file with a second hard link (it may lie elsewhere)', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const elsewhere = join(tempFolder('postfuchs-anderswo-'), 'geheim.pdf')
    writeFileSync(elsewhere, 'Nicht aus dem Archiv')
    mkdirSync(join(context.config.archiveDir, '2026/11/fremd'))
    linkSync(elsewhere, join(context.config.archiveDir, '2026/11/fremd/a.pdf'))
    const result = await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    expect(result).toMatchObject({ files: 4, skippedFiles: 1 })
    expect(objectsOf(target)).not.toContain(sha256('Nicht aus dem Archiv'))
  })

  it('gives up on a file that cannot be read instead of waiting forever', async () => {
    const target = tempFolder('postfuchs-ziel-')
    const session = await folderSession(target)
    await session.makeFolder('postfuchs-sicherung')
    await session.makeFolder('postfuchs-sicherung/objekte')
    await session.makeFolder('postfuchs-sicherung/objekte/ab')
    // Opening a folder works, reading it fails (EISDIR).
    const unreadable = tempFolder('postfuchs-unlesbar-')
    await expect(
      uploadObject(
        session,
        '2026-11-23T03-00-00Z',
        unreadable,
        'ab'.repeat(32),
      ),
    ).rejects.toMatchObject({ kind: 'source-unreadable' })
    // Nothing is left, not even the temporary file.
    expect(readdirSync(join(target, 'postfuchs-sicherung/objekte/ab'))).toEqual(
      [],
    )
  })

  it('counts a run whose clean-up fails as done, with the new stand complete', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    // The NAS lets PostFuchs write but not delete.
    const result = await backup('2026-11-23T03:00:00.000Z', {
      keepDays: 1,
      readBack: { prefix: '7', damaged: new Set([absentHash]) },
      session: (session) => ({
        ...session,
        removeFile: () =>
          Promise.reject(new BackupError('target-not-writable')),
      }),
    })
    expect(result).toMatchObject({
      stand: '2026-11-23T03-00-00Z',
      pruneFailed: true,
      readBack: { damaged: [absentHash] },
    })
    expect(standsOf(target)).toEqual([
      '2026-11-22T03-00-00Z',
      '2026-11-23T03-00-00Z',
    ])
  })
})

describe('the home network', () => {
  it('takes private, local and link-local addresses only', () => {
    for (const address of [
      '10.123.45.67',
      '192.168.1.5',
      '172.31.255.1',
      '127.0.0.1',
      '169.254.10.1',
      '::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:10.123.45.67',
    ])
      expect(isHomeAddress(address), address).toBe(true)
    for (const address of [
      '8.8.8.8',
      '172.32.0.1',
      '100.64.0.1',
      '2001:db8::1',
      '::ffff:8.8.8.8',
      'nas.example',
    ])
      expect(isHomeAddress(address), address).toBe(false)
  })

  it('is checked before every connection', async () => {
    expect(await homeAddress('127.0.0.1')).toBe('127.0.0.1')
    await expect(homeAddress('8.8.8.8')).rejects.toMatchObject({
      kind: 'not-home-network',
    })
  })
})

describe('restoring a stand', () => {
  function oldSource() {
    const config = loadConfig(tempEnvironment())
    const staged = stageMigrations(config.dataDir, 18, '0017_backup')
    const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      sqlite.close()
    })
    migrateDatabase(sqlite, staged)
    return { config, sqlite, db: drizzle(sqlite, { schema }) }
  }

  it('updates only the restored copy of an old stand and marks setup even without a settings row', async () => {
    const context = oldSource()
    context.sqlite.exec(`INSERT INTO document
      (sha256, source, original_file_name, original_path, analyzed_at)
      VALUES ('alt', 'scan', 'alt.pdf', 'alt.pdf', '2026-11-20T09:00:00Z')`)
    const folder = tempFolder('postfuchs-alter-stand-')
    await backupOf(context, folder)('2026-11-23T03:00:00.000Z')
    const oldFiles = filesBelow(folder)
    const destination = loadConfig(tempEnvironment())
    const restored = await restoreBackup({
      source: folder,
      archiveDir: destination.archiveDir,
      dataDir: destination.dataDir,
    })
    expect(restored.heldForClick).toBe(1)
    expect(filesBelow(folder)).toEqual(oldFiles)
    const current = openDatabase(destination.dataDir)
    try {
      expect(
        current.sqlite
          .prepare('SELECT enabled, restore_pending FROM backup_settings')
          .all(),
      ).toEqual([{ enabled: 0, restore_pending: 1 }])
      expect(
        current.sqlite
          .prepare('SELECT analysis_error_code FROM document')
          .pluck()
          .get(),
      ).toBe('request_interrupted')
    } finally {
      current.sqlite.close()
    }
  })

  const wrongHistory =
    "UPDATE __drizzle_migrations SET hash = 'unexpected' WHERE rowid = 1"
  it.each([
    {
      issue: '0017 migration history',
      make: oldSource,
      change: wrongHistory,
      reason: 'erste Abweichung',
    },
    {
      issue: 'current migration history',
      make: source,
      change: wrongHistory,
      reason: 'erste Abweichung',
    },
    {
      issue: 'missing password column',
      make: source,
      change: 'ALTER TABLE backup_settings DROP COLUMN smb_password_encrypted',
      reason: 'smb_password_encrypted',
    },
    {
      issue: 'missing read-back table',
      make: source,
      change: 'DROP TABLE backup_read_back',
      reason: 'backup_read_back',
    },
  ])(
    'leaves the installed database in place on an inconsistent stand ($issue)',
    async ({ make, change, reason }) => {
      const context = make()
      context.sqlite.exec(change)
      const folder = tempFolder('postfuchs-defekter-stand-')
      await backupOf(context, folder)('2026-11-23T03:00:00.000Z')
      await expectRejectedOverwrite(folder, reason)
    },
  )

  it('clears read-back findings and progress in the restored database', async () => {
    const context = source()
    context.sqlite.exec(`
      INSERT INTO backup_damaged_copy (target, sha256, found_at)
      VALUES ('ordner', '1111111111111111111111111111111111111111111111111111111111111111', '2026-11-21T03:00:00.000Z');
      INSERT INTO backup_read_back (target, prefix, repaired_copies, updated_at)
      VALUES ('ordner', '7', 2, '2026-11-22T03:00:00.000Z');
    `)
    const target = tempFolder('postfuchs-ziel-')
    await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    const restoredEnvironment = tempEnvironment()

    await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    const sqlite = new Database(
      join(restoredEnvironment.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite'),
      { readonly: true, fileMustExist: true },
    )
    try {
      expect(sqlite.prepare('SELECT * FROM backup_damaged_copy').all()).toEqual(
        [],
      )
      expect(sqlite.prepare('SELECT * FROM backup_read_back').all()).toEqual([])
    } finally {
      sqlite.close()
    }
  })

  it('restores into an archive that contains only cached large preview images', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    const restoredEnvironment = tempEnvironment()
    const archiveDir = restoredEnvironment.POSTFUCHS_ARCHIVE_DIR
    putFile(archiveDir, zoomCacheFile, Buffer.from([0xff, 0xd8, 0xff]))

    const restored = await restoreBackup({
      source: target,
      archiveDir,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(restored).toMatchObject({ stand: '2026-11-23T03-00-00Z', files: 4 })
    expect(existsSync(join(archiveDir, '.vorschau'))).toBe(false)
    expect(
      readFileSync(
        join(archiveDir, '2026/11', sha256(letterB), 'original.pdf'),
      ),
    ).toEqual(letterB)
  })

  it('clears the preview cache on restore without following a link out of it', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    const restoredEnvironment = tempEnvironment()
    const archiveDir = restoredEnvironment.POSTFUCHS_ARCHIVE_DIR
    const outside = tempFolder('postfuchs-aussen-')
    writeFileSync(join(outside, 'seite-001.jpg'), 'außen')
    mkdirSync(join(archiveDir, '.vorschau'), { recursive: true })
    symlinkSync(
      outside,
      join(
        archiveDir,
        '.vorschau',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ),
    )

    await restoreBackup({
      source: target,
      archiveDir,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(existsSync(join(archiveDir, '.vorschau'))).toBe(false)
    expect(readFileSync(join(outside, 'seite-001.jpg'), 'utf8')).toBe('außen')
  })

  it('stops at a damaged file and leaves nothing under its name', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    writeFileSync(
      join(
        target,
        'postfuchs-sicherung/objekte',
        sha256(letterB).slice(0, 2),
        sha256(letterB),
      ),
      // Same length, one letter changed.
      Buffer.from(letterB.toString().replace('B', 'X')),
    )
    const restoredEnvironment = tempEnvironment()
    await expect(
      restoreBackup({
        source: target,
        archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
        dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
      }),
    ).rejects.toThrow('beschädigt')
    const restored = archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)
    expect(Object.keys(restored)).not.toContain(
      `2026/11/${sha256(letterB)}/original.pdf`,
    )
    expect(
      existsSync(
        join(restoredEnvironment.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite'),
      ),
    ).toBe(false)
    // PostFuchs does not start empty beside half an archive.
    expect(() => openDatabase(restoredEnvironment.POSTFUCHS_DATA_DIR)).toThrow(
      DataFileError,
    )
  })

  it('reads only from the backup, never through a link in its folders', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await backupOf(context, target)('2026-11-23T03:00:00.000Z')
    // A prefix folder of "objekte" replaced by a link to a copy elsewhere.
    const prefix = sha256(letterA).slice(0, 2)
    const objects = join(target, 'postfuchs-sicherung/objekte')
    const elsewhere = tempFolder('postfuchs-anderswo-')
    for (const name of readdirSync(join(objects, prefix)))
      writeFileSync(
        join(elsewhere, name),
        readFileSync(join(objects, prefix, name)),
      )
    rmSync(join(objects, prefix), { recursive: true })
    symlinkSync(elsewhere, join(objects, prefix))
    const restoredEnvironment = tempEnvironment()
    await expect(
      restoreBackup({
        source: target,
        archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
        dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
      }),
    ).rejects.toThrow('Verknüpfungen')
  })

  it('never writes outside the archive, whatever the list says', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const { stand } = await backupOf(
      context,
      target,
    )('2026-11-23T03:00:00.000Z')
    const manifestPath = join(
      target,
      'postfuchs-sicherung/staende',
      stand,
      'manifest.json',
    )
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      files: { path: string }[]
    }
    manifest.files[0]!.path = '2026/10/../../../../ausserhalb.pdf'
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const restoredEnvironment = tempEnvironment()
    await expect(
      restoreBackup({
        source: target,
        archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
        dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
      }),
    ).rejects.toThrow('beschädigt oder unvollständig')
    const root = dirname(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)
    expect(existsSync(join(root, 'ausserhalb.pdf'))).toBe(false)
    expect(existsSync(join(dirname(root), 'ausserhalb.pdf'))).toBe(false)
  })
})

describe('the folder target', () => {
  it('never follows a link where its folder should be', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const elsewhere = tempFolder('postfuchs-anderswo-')
    symlinkSync(elsewhere, join(target, 'postfuchs-sicherung'))
    await expect(
      backupOf(context, target)('2026-11-23T03:00:00.000Z'),
    ).rejects.toMatchObject({ kind: 'target-missing' })
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('refuses a folder on the same drive as the archive (an unmounted share)', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    await expect(
      folderTarget({
        root: target,
        otherDrivesThan: [context.config.archiveDir],
      }).open(),
    ).rejects.toMatchObject({ kind: 'target-missing' })
  })

  it('starts a new backup only on a network share, and goes on where one exists', async () => {
    const target = tempFolder('postfuchs-ziel-')
    // Magic numbers from Linux include/uapi/linux/magic.h and cifsglob.h.
    const ext4 = 0xef53
    const cifs = 0xff534d42
    const nfs = 0x6969
    const on = (type: number) =>
      folderTarget({
        root: target,
        otherDrivesThan: [],
        requireMount: true,
        fileSystemType: async () => type,
      })
    // The empty mount point of an unmounted share lies on the local disk.
    await expect(on(ext4).open()).rejects.toMatchObject({
      kind: 'target-missing',
    })
    expect(readdirSync(target)).toEqual([])
    await expect(on(cifs).open()).resolves.toBeDefined()
    await expect(on(nfs).open()).resolves.toBeDefined()
    // A temporary folder of the test machine is no network share either.
    const strict = folderTarget({
      root: target,
      otherDrivesThan: [],
      requireMount: true,
    })
    await expect(strict.open()).rejects.toMatchObject({
      kind: 'target-missing',
    })
    // A backup that is already there (only on the mounted share) goes on.
    mkdirSync(join(target, 'postfuchs-sicherung'))
    await expect(strict.open()).resolves.toBeDefined()
  })

  it('takes only plain names joined by "/"', () => {
    for (const path of ['../x', 'a/../b', '/a', 'a//b', '.', 'a/./b', ''])
      expect(() => checkRelativePath(path), path).toThrow(BackupError)
    expect(
      checkRelativePath('postfuchs-sicherung/staende/.unfertig-x'),
    ).toEqual(['postfuchs-sicherung', 'staende', '.unfertig-x'])
  })
})

describe('a backup run never loses the last good copy', () => {
  const originalB = `2026/11/${sha256(letterB)}/original.pdf`
  const objectFile = (target: string, content: Buffer) =>
    join(
      target,
      'postfuchs-sicherung/objekte',
      sha256(content).slice(0, 2),
      sha256(content),
    )
  const manifestOf = (target: string, stand: string) =>
    JSON.parse(
      readFileSync(
        join(target, 'postfuchs-sicherung/staende', stand, 'manifest.json'),
        'utf8',
      ),
    ) as { files: { path: string; sha256: string; size: number }[] }

  it('takes an original lost on the server over from an older stand', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    // The original of letter B is lost on the server; its row stays.
    rmSync(join(context.config.archiveDir, originalB), { force: true })

    const second = await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(second.skippedFiles).toBe(1)
    expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
    expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(letterB),
      size: letterB.length,
    })
    expect(readFileSync(objectFile(target, letterB))).toEqual(letterB)

    // Another run still without it: taken over again.
    await backup('2026-11-23T03:00:00.000Z', { keepDays: 1 })
    expect(standsOf(target)).toEqual(['2026-11-23T03-00-00Z'])

    // The newest stand gives the letter back.
    const restoredEnvironment = tempEnvironment()
    const restored = await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(restored).toMatchObject({
      stand: '2026-11-23T03-00-00Z',
      missingOriginals: 0,
    })
    expect(
      archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)[originalB],
    ).toEqual(letterB)
  })

  it.each([
    { case: 'lost on the server', damage: (path: string) => rmSync(path) },
    {
      case: 'damaged on the server',
      damage: (path: string) => {
        chmodSync(path, 0o600)
        writeFileSync(path, Buffer.from('%PDF-1.4 Erfundener Brief X, privat'))
      },
    },
  ])(
    'finds the intact original by its name while the older list cannot be read ($case)',
    async ({ damage }) => {
      const context = source()
      const target = tempFolder('postfuchs-ziel-')
      const backup = backupOf(context, target)
      await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
      damage(join(context.config.archiveDir, originalB))
      const second = await backup('2026-11-22T03:00:00.000Z', {
        keepDays: 1,
        session: (session) => ({
          ...session,
          async readFile(path, maxBytes) {
            // The NAS fails this one read (e.g. a short network hiccup).
            if (path.includes('2026-11-21T03-00-00Z'))
              throw new BackupError('unreachable')
            return session.readFile(path, maxBytes)
          },
        }),
      })
      expect(second.pruneFailed).toBe(false)
      expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
      expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
        path: originalB,
        sha256: sha256(letterB),
        size: letterB.length,
      })
      expect(readFileSync(objectFile(target, letterB))).toEqual(letterB)
    },
  )

  it('removes nothing while an older list cannot be read and a letter has no intact copy', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    // Damaged before the first backup: only its damaged bytes are on the NAS.
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    rmSync(join(context.config.archiveDir, originalB))
    const second = await backup('2026-11-22T03:00:00.000Z', {
      keepDays: 1,
      readBack: { prefix: '7', damaged: new Set([absentHash]) },
      session: (session) => ({
        ...session,
        async readFile(path, maxBytes) {
          // The NAS fails this one read (e.g. a short network hiccup).
          if (path.includes('2026-11-21T03-00-00Z'))
            throw new BackupError('unreachable')
          return session.readFile(path, maxBytes)
        },
      }),
    })
    expect(second.pruneFailed).toBe(true)
    expect(second.readBack).toMatchObject({ damaged: [absentHash] })
    expect(standsOf(target)).toEqual([
      '2026-11-21T03-00-00Z',
      '2026-11-22T03-00-00Z',
    ])
    expect(readFileSync(objectFile(target, damaged))).toEqual(damaged)
  })

  it('does not wait for an older list that is damaged for good', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    rmSync(join(context.config.archiveDir, originalB))
    // Cut to nothing on the NAS: no restore could use that stand.
    writeFileSync(
      join(
        target,
        'postfuchs-sicherung/staende/2026-11-21T03-00-00Z/manifest.json',
      ),
      '',
    )
    const second = await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(second.pruneFailed).toBe(false)
    expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
  })

  it('checks the content of an object it finds only by its name', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    rmSync(join(context.config.archiveDir, originalB))
    // Cut short on the NAS, and the list naming its size cannot be read.
    writeFileSync(objectFile(target, letterB), letterB.subarray(0, 10))
    await backup('2026-11-22T03:00:00.000Z', {
      keepDays: 1,
      session: (session) => ({
        ...session,
        async readFile(path, maxBytes) {
          // The NAS fails this one read (e.g. a short network hiccup).
          if (path.includes('2026-11-21T03-00-00Z'))
            throw new BackupError('unreachable')
          return session.readFile(path, maxBytes)
        },
      }),
    })
    expect(
      manifestOf(target, '2026-11-22T03-00-00Z').files.map(({ path }) => path),
    ).not.toContain(originalB)
  })

  it('asks the size of each object when the listing tells none', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z')
    writeFileSync(objectFile(target, letterB), letterB.subarray(0, 10))
    const second = await backup('2026-11-22T03:00:00.000Z', {
      session: (session) => ({
        ...session,
        async list(path) {
          return (await session.list(path))?.map(({ name, kind }) => ({
            name,
            kind,
          }))
        },
      }),
    })
    // The database copy and the object cut short.
    expect(second.uploadedFiles).toBe(2)
    expect(readFileSync(objectFile(target, letterB))).toEqual(letterB)
  })

  it('keeps the larger damaged copy when none is intact', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    // Later the file on the server is cut to nothing.
    writeFileSync(join(context.config.archiveDir, originalB), '')
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(damaged),
      size: damaged.length,
    })
  })

  it('changes nothing outside the archive for an original with a second name', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backupOf(context, target)('2026-11-21T03:00:00.000Z')
    const installed = tempEnvironment()
    const outside = join(tempFolder('postfuchs-anderswo-'), 'brief.pdf')
    writeFileSync(outside, letterB, { mode: 0o644 })
    mkdirSync(dirname(join(installed.POSTFUCHS_ARCHIVE_DIR, originalB)), {
      recursive: true,
    })
    linkSync(outside, join(installed.POSTFUCHS_ARCHIVE_DIR, originalB))
    await restoreBackup({
      source: target,
      archiveDir: installed.POSTFUCHS_ARCHIVE_DIR,
      dataDir: installed.POSTFUCHS_DATA_DIR,
      overwrite: true,
    })
    expect(statSync(outside).mode & 0o777).toBe(0o644)
    expect(readFileSync(outside)).toEqual(letterB)
  })

  it('never replaces an intact original here with damaged bytes of a stand', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backupOf(context, target)('2026-11-21T03:00:00.000Z')
    // Another installation still has the intact original.
    const installed = tempEnvironment()
    putFile(installed.POSTFUCHS_ARCHIVE_DIR, originalB, letterB)
    await restoreBackup({
      source: target,
      archiveDir: installed.POSTFUCHS_ARCHIVE_DIR,
      dataDir: installed.POSTFUCHS_DATA_DIR,
      overwrite: true,
    })
    expect(archiveFiles(installed.POSTFUCHS_ARCHIVE_DIR)[originalB]).toEqual(
      letterB,
    )
  })

  it('never takes over an object cut short on the NAS by its name', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    rmSync(join(context.config.archiveDir, originalB))
    writeFileSync(objectFile(target, letterB), letterB.subarray(0, 10))
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(
      manifestOf(target, '2026-11-22T03-00-00Z').files.map(({ path }) => path),
    ).not.toContain(originalB)
  })

  it('never takes over a damaged original of a letter being deleted for good', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    context.sqlite
      .prepare('UPDATE document SET purge_started_at = ?')
      .run('2026-11-21 12:00:00')
    const path = join(context.config.archiveDir, originalB)
    chmodSync(path, 0o600)
    writeFileSync(path, Buffer.from('%PDF-1.4 Erfundener Brief X, privat'))
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(
      manifestOf(target, '2026-11-22T03-00-00Z').files.map(({ path }) => path),
    ).not.toContain(originalB)
    expect(objectsOf(target)).not.toContain(sha256(letterB))
  })

  it('does not hold on to an original of a letter being deleted for good', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    // Deleting for good began: the original is gone, the row not yet.
    context.sqlite
      .prepare('UPDATE document SET purge_started_at = ?')
      .run('2026-11-21 12:00:00')
    rmSync(join(context.config.archiveDir, originalB), { force: true })
    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
    expect(objectsOf(target)).not.toContain(sha256(letterB))
  })

  it('sends an object again whose copy on the NAS has the wrong size', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z')
    // The NAS lost the end of the object (e.g. power loss after the rename).
    writeFileSync(objectFile(target, letterB), letterB.subarray(0, 10))

    const second = await backup('2026-11-22T03:00:00.000Z')
    // The database copy and the damaged object.
    expect(second.uploadedFiles).toBe(2)
    expect(readFileSync(objectFile(target, letterB))).toEqual(letterB)

    // Every stand that lists it is whole again.
    const restoredEnvironment = tempEnvironment()
    await restoreBackup({
      source: target,
      stand: '2026-11-21T03-00-00Z',
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(
      archiveFiles(restoredEnvironment.POSTFUCHS_ARCHIVE_DIR)[originalB],
    ).toEqual(letterB)
  })

  it('takes the intact copy over even when a newer stand holds a damaged one', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z')
    // A newer stand lists damaged bytes for the original of letter B.
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    const stands = join(target, 'postfuchs-sicherung/staende')
    const manifest = manifestOf(target, '2026-11-21T03-00-00Z')
    mkdirSync(join(stands, '2026-11-21T04-00-00Z'))
    writeFileSync(
      join(stands, '2026-11-21T04-00-00Z/manifest.json'),
      JSON.stringify({
        ...manifest,
        stand: '2026-11-21T04-00-00Z',
        files: manifest.files.map((file) =>
          file.path === originalB
            ? { ...file, sha256: sha256(damaged), size: damaged.length }
            : file,
        ),
      }),
    )
    putFile(
      join(target, 'postfuchs-sicherung/objekte'),
      `${sha256(damaged).slice(0, 2)}/${sha256(damaged)}`,
      damaged,
    )
    rmSync(join(context.config.archiveDir, originalB), { force: true })

    await backup('2026-11-22T03:00:00.000Z')
    expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(letterB),
      size: letterB.length,
    })
  })

  it('takes damaged bytes over when no stand holds the original intact', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    writeFileSync(join(context.config.archiveDir, originalB), damaged)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    // Then the file is lost on the server as well.
    rmSync(join(context.config.archiveDir, originalB), { force: true })

    await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
    expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(damaged),
      size: damaged.length,
    })
    expect(readFileSync(objectFile(target, damaged))).toEqual(damaged)
    // Restoring it says that the letter is only there damaged.
    const restoredEnvironment = tempEnvironment()
    const restored = await restoreBackup({
      source: target,
      archiveDir: restoredEnvironment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: restoredEnvironment.POSTFUCHS_DATA_DIR,
    })
    expect(restored.missingOriginals).toBe(1)
  })

  it('trusts the name of an object when the target tells no size', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z')
    const second = await backup('2026-11-22T03:00:00.000Z', {
      session: (session) => ({
        ...session,
        async list(path) {
          return (await session.list(path))?.map(({ name, kind }) => ({
            name,
            kind,
          }))
        },
      }),
    })
    // Only the new database copy, not the whole archive again.
    expect(second.uploadedFiles).toBe(1)
  })

  it('never takes an original whose content no longer matches its name', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const backup = backupOf(context, target)
    await backup('2026-11-21T03:00:00.000Z', { keepDays: 1 })
    // A disk error changed the original: same length, other bytes.
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    expect(damaged.length).toBe(letterB.length)
    const path = join(context.config.archiveDir, originalB)
    chmodSync(path, 0o600)
    writeFileSync(path, damaged)

    const second = await backup('2026-11-22T03:00:00.000Z', { keepDays: 1 })
    expect(second.skippedFiles).toBe(1)
    expect(objectsOf(target)).not.toContain(sha256(damaged))
    // The intact copy of the stand before is taken over.
    expect(standsOf(target)).toEqual(['2026-11-22T03-00-00Z'])
    expect(manifestOf(target, '2026-11-22T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(letterB),
      size: letterB.length,
    })
    expect(readFileSync(objectFile(target, letterB))).toEqual(letterB)
  })

  it('keeps the bytes of a damaged original no stand holds intact', async () => {
    const context = source()
    const target = tempFolder('postfuchs-ziel-')
    const damaged = Buffer.from('%PDF-1.4 Erfundener Brief X, privat')
    const path = join(context.config.archiveDir, originalB)
    writeFileSync(path, damaged)

    const first = await backupOf(context, target)('2026-11-21T03:00:00.000Z')
    expect(first.skippedFiles).toBe(1)
    expect(manifestOf(target, '2026-11-21T03-00-00Z').files).toContainEqual({
      path: originalB,
      sha256: sha256(damaged),
      size: damaged.length,
    })
    expect(readFileSync(objectFile(target, damaged))).toEqual(damaged)
  })
})

const requireSmb = process.env.POSTFUCHS_REQUIRE_SMB_TESTS === '1'

describe.each(['Ordner', 'WebDAV', 'SMB'] as const)(
  'pruning over %s',
  (way) => {
    async function nas(): Promise<{
      root: string
      open: () => Promise<TargetSession>
    }> {
      if (way === 'WebDAV') {
        const server = await startWebDavServer()
        return {
          root: server.directory,
          open: () =>
            webdavTarget({
              host: '127.0.0.1',
              port: server.port,
              encryption: 'none',
              path: '',
              username: webdavUser,
              password: new Secret(webdavPassword),
              operationMs: 10_000,
            }).open(),
        }
      }
      if (way === 'SMB') {
        const server = await smbFixture()
        return {
          root: join(server.directory, 'share'),
          open: () =>
            smbTarget({
              host: smbHost,
              port: server.port,
              username: server.username,
              password: new Secret(server.password),
              share: 'Sicherung',
              path: '',
              encryption: 'required',
            }).open(),
        }
      }
      const root = tempFolder('postfuchs-ziel-')
      return { root, open: () => folderSession(root) }
    }

    it.skipIf(way === 'SMB' && missingSmbTools.length > 0 && !requireSmb)(
      'removes nothing while the list of stands disagrees with a second reading',
      async () => {
        const context = source()
        const { root, open } = await nas()
        const backup = backupOf(context, root, open)
        await backup('2026-11-21T03:00:00.000Z', { keepDays: 3 })
        // Letter B is deleted for good: only the oldest stand lists it.
        rmSync(join(context.config.archiveDir, `2026/11/${sha256(letterB)}`), {
          recursive: true,
        })
        context.sqlite.prepare('DELETE FROM document').run()
        await backup('2026-11-22T03:00:00.000Z', { keepDays: 3 })
        let standListings = 0
        const third = await backup('2026-11-23T03:00:00.000Z', {
          keepDays: 3,
          session: (session) => ({
            ...session,
            async list(path) {
              const entries = await session.list(path)
              if (path !== 'postfuchs-sicherung/staende') return entries
              standListings += 1
              // The NAS leaves the oldest stand out of the first list read
              // while pruning.
              return standListings === 2
                ? entries?.filter(({ name }) => name !== '2026-11-21T03-00-00Z')
                : entries
            },
          }),
        })
        expect(third.pruneFailed).toBe(true)
        expect(standsOf(root)).toEqual([
          '2026-11-21T03-00-00Z',
          '2026-11-22T03-00-00Z',
          '2026-11-23T03-00-00Z',
        ])
        expect(objectsOf(root)).toContain(sha256(letterB))
      },
      60_000,
    )

    it.skipIf(way === 'SMB' && missingSmbTools.length > 0 && !requireSmb).each([
      {
        which: 'an older stand seen at the start',
        hidden: '2026-11-21T03-00-00Z',
        reason: 'listing',
      },
      {
        which: 'its own new stand',
        hidden: '2026-11-23T03-00-00Z',
        reason: 'own',
      },
    ])(
      'holds the clean-up when $which is missing from both lists of the clean-up',
      async ({ hidden, reason }) => {
        const context = source()
        const { root, open } = await nas()
        const backup = backupOf(context, root, open)
        const hash =
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
        await backup('2026-11-21T03:00:00.000Z', { keepDays: 3 })
        // Letter B is deleted for good: only the oldest stand lists it.
        rmSync(join(context.config.archiveDir, '2026/11', hash), {
          recursive: true,
        })
        context.sqlite.prepare('DELETE FROM document').run()
        await backup('2026-11-22T03:00:00.000Z', { keepDays: 3 })

        const onPruneHeld = vi.fn()
        const stands = 'postfuchs-sicherung/staende'
        let published = false
        const third = await backup('2026-11-23T03:00:00.000Z', {
          keepDays: 2,
          onPruneHeld,
          session: (session) => ({
            ...session,
            async rename(from, to) {
              await session.rename(from, to)
              if (to === `${stands}/2026-11-23T03-00-00Z`) published = true
            },
            async list(path) {
              const entries = await session.list(path)
              return published && path === stands
                ? entries?.filter(({ name }) => name !== hidden)
                : entries
            },
          }),
        })
        expect(third).toMatchObject({
          pruneHeld: reason,
          pruneFailed: false,
          pruneChecked: false,
        })
        expect(standsOf(root)).toEqual([
          '2026-11-21T03-00-00Z',
          '2026-11-22T03-00-00Z',
          '2026-11-23T03-00-00Z',
        ])
        expect(objectsOf(root)).toContain(hash)
        expect(onPruneHeld.mock.calls).toEqual([[reason]])
      },
      60_000,
    )

    it.skipIf(way === 'SMB' && missingSmbTools.length > 0 && !requireSmb)(
      'holds the clean-up when the folder of the stands seems missing at the start',
      async () => {
        const context = source()
        const { root, open } = await nas()
        const backup = backupOf(context, root, open)
        const hash =
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
        await backup('2026-11-21T03:00:00.000Z', { keepDays: 3 })
        // Letter B is deleted for good: only the oldest stand lists it.
        rmSync(join(context.config.archiveDir, '2026/11', hash), {
          recursive: true,
        })
        context.sqlite.prepare('DELETE FROM document').run()
        await backup('2026-11-22T03:00:00.000Z', { keepDays: 3 })

        const onPruneHeld = vi.fn()
        let standListings = 0
        const third = await backup('2026-11-23T03:00:00.000Z', {
          keepDays: 2,
          onPruneHeld,
          session: (session) => ({
            ...session,
            async list(path) {
              if (path !== 'postfuchs-sicherung/staende')
                return session.list(path)
              standListings += 1
              // The target says the folder it has just made does not exist;
              // every later list is complete.
              return standListings === 1 ? undefined : session.list(path)
            },
          }),
        })
        expect(standListings).toBeGreaterThan(1)
        expect(third).toMatchObject({
          pruneHeld: 'listing',
          pruneFailed: false,
          pruneChecked: false,
        })
        expect(standsOf(root)).toEqual([
          '2026-11-21T03-00-00Z',
          '2026-11-22T03-00-00Z',
          '2026-11-23T03-00-00Z',
        ])
        expect(objectsOf(root)).toContain(hash)
        expect(onPruneHeld.mock.calls).toEqual([['listing']])
      },
      60_000,
    )

    it.skipIf(way === 'SMB' && missingSmbTools.length > 0 && !requireSmb)(
      'removes the old stand and its objects when every stand seen at the start is listed',
      async () => {
        const context = source()
        const { root, open } = await nas()
        const backup = backupOf(context, root, open)
        const hash =
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
        await backup('2026-11-21T03:00:00.000Z', { keepDays: 3 })
        rmSync(join(context.config.archiveDir, '2026/11', hash), {
          recursive: true,
        })
        context.sqlite.prepare('DELETE FROM document').run()
        await backup('2026-11-22T03:00:00.000Z', { keepDays: 3 })
        await backup('2026-11-23T03:00:00.000Z', { keepDays: 3 })
        expect(objectsOf(root)).toContain(hash)

        const fourth = await backup('2026-11-24T03:00:00.000Z', { keepDays: 3 })
        expect(fourth).toMatchObject({
          pruneHeld: null,
          pruneFailed: false,
          pruneChecked: true,
        })
        expect(standsOf(root)).toEqual([
          '2026-11-22T03-00-00Z',
          '2026-11-23T03-00-00Z',
          '2026-11-24T03-00-00Z',
        ])
        expect(objectsOf(root)).not.toContain(hash)
      },
      60_000,
    )
  },
)
