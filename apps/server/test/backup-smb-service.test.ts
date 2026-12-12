import { execFile } from 'node:child_process'
import { existsSync, readdirSync, writeSync } from 'node:fs'
import {
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { backupStatusSchema } from '@postfuchs/shared'
import Database from 'better-sqlite3'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { folderTarget } from '../src/backup/folder-target.js'
import {
  allocationUnit,
  planRestoreSpace,
} from '../src/backup/restore-remote.js'
import { restoreBackup } from '../src/backup/restore.js'
import { runBackup } from '../src/backup/run.js'
import {
  BackupSettingsError,
  createBackupService,
  type BackupService,
} from '../src/backup/service.js'
import { parseListing } from '../src/backup/smb-target.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents, userAccounts } from '../src/db/schema.js'
import {
  acquireArchiveLock,
  acquireFolderLocks,
} from '../src/ingestion/lock.js'
import { runRestoreCommand } from '../src/restore.js'
import { tempEnvironment } from './fixtures.js'
import {
  missingSmbTools,
  readSmbInvocations,
  smbClientWrapper,
  smbFixture,
  smbHost,
} from './smb-fixture.js'

const requireTools = process.env.POSTFUCHS_REQUIRE_SMB_TESTS === '1'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, stat: vi.fn(actual.stat), statfs: vi.fn(actual.statfs) }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, writeSync: vi.fn(actual.writeSync) }
})

async function backupService(port?: number, smbclientPath?: string) {
  const config = loadConfig(tempEnvironment())
  const { db, sqlite } = openDatabase(config.dataDir)
  const account = db
    .insert(userAccounts)
    .values({
      username: 'anna',
      passwordHash: 'erfunden',
      displayName: 'Anna',
    })
    .returning({ id: userAccounts.id })
    .get()
  const app = Fastify()
  const clock = { now: new Date('2026-11-23T02:00:00.000Z') }
  const service = createBackupService({
    config,
    db,
    sqlite,
    logger: app.log,
    now: () => clock.now,
    tickMs: 0,
    smbPort: port,
    smbclientPath,
    smbOperationMs: 5_000,
  })
  onTestFinished(async () => {
    try {
      await service.stop()
      await app.close()
    } finally {
      sqlite.close()
    }
  })
  await service.start()
  return { service, accountId: account.id, config, db, sqlite, clock }
}

function settings(
  credentials = {
    username: 'sicherung',
    password: 'Erfundenes-SMB-Passwort-7',
  },
) {
  return {
    target: 'smb' as const,
    sftp: null,
    smb: {
      host: smbHost,
      share: 'Sicherung',
      path: '',
      username: credentials.username,
      password: credentials.password,
      allowUnencrypted: false,
    },
  }
}

async function runNow(service: BackupService) {
  expect(service.runNow()).toBe('started')
  await service.idle()
}

const searchablePath =
  '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/durchsuchbar.pdf'

async function seedArchive({
  config,
  db,
}: Awaited<ReturnType<typeof backupService>>) {
  const originalPath =
    '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/original.pdf'
  const original = join(config.archiveDir, originalPath)
  await mkdir(dirname(original), { recursive: true })
  await writeFile(original, '%PDF-1.4 Erfundener Brief B, privat')
  await writeFile(
    join(config.archiveDir, searchablePath),
    '%PDF-1.4 Erfundener Brief B, durchsuchbar',
  )
  db.insert(documents)
    .values({
      sha256:
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      source: 'privat',
      originalFileName: 'Erfundener Brief B.pdf',
      originalPath,
      receivedAt: '2026-11-20 10:00:00',
      ocrStatus: 'complete',
      analysisStatus: 'skipped',
    })
    .run()
}

async function saveStand(
  nas: Awaited<ReturnType<typeof smbFixture>>,
  folder = '',
) {
  const backup = await backupService(nas.port)
  await seedArchive(backup)
  const update = settings(nas)
  if (folder) await mkdir(join(nas.share, folder), { recursive: true })
  update.smb.path = folder
  await backup.service.updateSettings(update, backup.accountId)
  await backup.service.updateSettings({ enabled: true }, backup.accountId)
  await runNow(backup.service)
  expect(backup.service.status().lastRun).toMatchObject({
    status: 'success',
    stand: '2026-11-23T02-00-00Z',
  })
  return backup
}

async function expectRestored(archiveDir: string, dataDir: string) {
  const restoredDb = new Database(join(dataDir, 'postfuchs.sqlite'), {
    readonly: true,
    fileMustExist: true,
  })
  try {
    expect(
      restoredDb
        .prepare('SELECT source, original_file_name FROM document')
        .all(),
    ).toEqual([
      { source: 'privat', original_file_name: 'Erfundener Brief B.pdf' },
    ])
  } finally {
    restoredDb.close()
  }
  expect(
    await readFile(
      join(
        archiveDir,
        '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/original.pdf',
      ),
      'utf8',
    ),
  ).toBe('%PDF-1.4 Erfundener Brief B, privat')
  expect(await readFile(join(archiveDir, searchablePath), 'utf8')).toBe(
    '%PDF-1.4 Erfundener Brief B, durchsuchbar',
  )
}

function smbRestore(
  nas: Awaited<ReturnType<typeof smbFixture>>,
  folder = '',
  onOutput?: (line: string) => void,
) {
  const env = tempEnvironment()
  const dataDir = env.POSTFUCHS_DATA_DIR
  const archiveDir = env.POSTFUCHS_ARCHIVE_DIR
  const output: string[] = []
  const warnings: string[] = []
  const args = [
    '--smb',
    `//${smbHost}/Sicherung${folder ? '/' + folder : ''}`,
    '--benutzer',
    nas.username,
  ]
  return {
    archiveDir,
    args,
    dataDir,
    env,
    output,
    warnings,
    run: (...extra: string[]) =>
      runRestoreCommand([...args, ...extra], {
        env,
        password: nas.password,
        smbPort: nas.port,
        output: (line) => {
          output.push(line)
          onOutput?.(line)
        },
        warning: (line) => warnings.push(line),
      }),
  }
}

async function downloadFolders(path: string) {
  return (await readdir(path)).filter((name) =>
    name.startsWith('.wiederherstellung-download-'),
  )
}

async function seedOldDownloads(base: string, linkedFolder: string) {
  const old = join(
    base,
    '.wiederherstellung-download-1760000000000-012345abcdef',
  )
  const link = join(
    base,
    '.wiederherstellung-download-1760000000000-112345abcdef',
  )
  const file = join(
    base,
    '.wiederherstellung-download-1760000000000-212345abcdef',
  )
  const unrelated = join(base, '.wiederherstellung-download-andere-dateien')
  await Promise.all([mkdir(old), mkdir(unrelated), mkdir(linkedFolder)])
  await Promise.all([
    writeFile(join(old, 'Brief.pdf'), 'Erfundener Brief'),
    writeFile(
      join(linkedFolder, 'Brief.pdf'),
      'Erfundener Brief im anderen Ordner',
    ),
    writeFile(file, 'Erfundene Datei'),
    symlink(linkedFolder, link),
  ])
  return { old, link, file, unrelated }
}

async function expectOldDownloadsRemoved({
  old,
  link,
  file,
  unrelated,
}: Awaited<ReturnType<typeof seedOldDownloads>>) {
  await expect(stat(old)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
  expect(await readFile(join(link, 'Brief.pdf'), 'utf8')).toBe(
    'Erfundener Brief im anderen Ordner',
  )
  expect(await readFile(file, 'utf8')).toBe('Erfundene Datei')
  expect((await stat(unrelated)).isDirectory()).toBe(true)
}

it.each([
  {
    placement: 'one device',
    disks: {
      download: { device: 1n, blockSize: 4096n },
      archive: { device: 1n, blockSize: 4096n },
      data: { device: 1n, blockSize: 4096n },
    },
    required: [[1n, 1_000_028_672n]],
  },
  {
    placement: 'download and database together',
    disks: {
      download: { device: 1n, blockSize: 4096n },
      archive: { device: 2n, blockSize: 4096n },
      data: { device: 1n, blockSize: 4096n },
    },
    required: [
      [1n, 1_000_016_384n],
      [2n, 1_000_012_288n],
    ],
  },
  {
    placement: 'three devices',
    disks: {
      download: { device: 1n, blockSize: 4096n },
      archive: { device: 2n, blockSize: 8192n },
      data: { device: 3n, blockSize: 1024n },
    },
    required: [
      [1n, 1_000_012_288n],
      [2n, 1_000_024_576n],
      [3n, 1_000_001_024n],
    ],
  },
])(
  'rounds each download object and restored file to the disk block size ($placement)',
  ({ disks, required }) => {
    const { requiredBytes } = planRestoreSpace(
      {
        database: { sha256: 'a', size: 1 },
        files: [
          { sha256: 'b', size: 1, path: 'eins.pdf' },
          { sha256: 'b', size: 1, path: 'zwei.pdf' },
          { sha256: 'a', size: 1, path: 'drei.pdf' },
        ],
      },
      20,
      disks,
    )
    expect([...requiredBytes]).toEqual(required)
  },
)

it.each([
  { blockSize: 1_000n, unit: 1_000n },
  { blockSize: 4_096n, unit: 4_096n },
  // ZFS reports its largest record size as the block size.
  { blockSize: 131_072n, unit: 4_096n },
])(
  'rounds restored files to at most 4 KiB ($blockSize)',
  ({ blockSize, unit }) => {
    expect(allocationUnit(blockSize)).toBe(unit)
  },
)

it('keeps a stand listed with Dc and the object referenced only by that stand', async () => {
  const backup = await backupService()
  await seedArchive(backup)
  const { config, db, sqlite } = backup
  const root = join(dirname(config.dataDir), 'sicherung')
  await mkdir(root)
  const files = await folderTarget({ root, otherDrivesThan: [] }).open()
  onTestFinished(() => files.close())
  const stands = 'postfuchs-sicherung/staende'
  const session: typeof files = {
    ...files,
    async list(path) {
      const entries = await files.list(path)
      if (path !== stands) return entries
      return entries?.flatMap((entry) =>
        entry.name === '2026-11-23T02-00-00Z'
          ? parseListing([
              '  2026-11-23T02-00-00Z   Dc  0  Mon Nov 23 02:00:00 2026',
            ])
          : [entry],
      )
    },
  }
  const run = (at: string) =>
    runBackup({
      sqlite,
      db,
      archiveDir: config.archiveDir,
      dataDir: config.dataDir,
      session,
      retention: { days: 2, weeks: 0, months: 0, years: 0 },
      loadReadBack: () => ({ prefix: '0', damaged: new Set() }),
      now: () => new Date(at),
    })

  await expect(run('2026-11-23T02:00:00.000Z')).resolves.toMatchObject({
    stand: '2026-11-23T02-00-00Z',
    pruneFailed: false,
  })
  await writeFile(
    join(config.archiveDir, searchablePath),
    '%PDF-1.4 Erfundener Brief B, neue Texterkennung',
  )
  const oldObject = join(
    root,
    'postfuchs-sicherung/objekte/62/62070b8fc7e89da9b982a11ef57391229b21f4e789d3e155e8e5a18980220466',
  )
  const orphan = join(dirname(oldObject), '62' + '0'.repeat(62))
  await writeFile(orphan, 'Erfundene Datei ohne Stand')

  await expect(run('2026-11-24T02:00:00.000Z')).resolves.toMatchObject({
    stand: '2026-11-24T02-00-00Z',
    pruneFailed: false,
  })
  expect((await readdir(join(root, stands))).sort()).toEqual([
    '2026-11-23T02-00-00Z',
    '2026-11-24T02-00-00Z',
  ])
  expect(await readFile(oldObject, 'utf8')).toBe(
    '%PDF-1.4 Erfundener Brief B, durchsuchbar',
  )
  await expect(stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
})

/**
 * A test here starts smbclient up to about 110 times, one after another;
 * measured under a load of about 30 on 32 cores that took 2 to 6 seconds,
 * while smbd started and stopped in about 0.1 seconds. The time only grows
 * with the machine's load (no fixed waiting), so the limit leaves room for
 * a machine that is busy with other test runs (#245).
 */
const smbTestMs = 60_000

describe.skipIf(missingSmbTools.length > 0 && !requireTools)(
  'backup service with a real SMB server',
  { timeout: smbTestMs },
  () => {
    beforeAll(() => {
      if (missingSmbTools.length > 0)
        throw new Error(
          `Missing SMB test programs: ${missingSmbTools.join(', ')}`,
        )
    })

    it('saves an encrypted stand without consent and restores its database and archive', async () => {
      const nas = await smbFixture()
      const backup = await backupService(nas.port)
      const { service, accountId, sqlite } = backup
      await seedArchive(backup)
      await service.updateSettings(settings(nas), accountId)
      const saved = await service.updateSettings({ enabled: true }, accountId)
      expect(saved.smb).toMatchObject({
        passwordSet: true,
        allowUnencrypted: false,
      })

      expect(await service.check()).toEqual({ ok: true, errorKind: null })
      await runNow(service)

      expect(service.status().lastRun).toMatchObject({
        status: 'success',
        errorKind: null,
      })
      expect(sqlite.prepare('SELECT target FROM backup_run').all()).toEqual([
        { target: 'smb' },
      ])
      expect(
        sqlite.prepare('SELECT target FROM backup_read_back').all(),
      ).toEqual([{ target: 'smb:127.0.0.1:Sicherung:' }])
      const manifest = JSON.parse(
        await readFile(
          join(
            nas.share,
            'postfuchs-sicherung/staende/2026-11-23T02-00-00Z/manifest.json',
          ),
          'utf8',
        ),
      )
      expect(manifest.files).toHaveLength(2)

      await service.updateSettings(
        {
          ...settings(nas),
          smb: { ...settings(nas).smb, password: '', allowUnencrypted: true },
        },
        accountId,
      )
      expect(service.status().smb).toMatchObject({
        passwordSet: true,
        allowUnencrypted: true,
      })
      // Save another stand with the password and consent both set.
      backup.clock.now = new Date('2026-11-24T02:00:00.000Z')
      await runNow(service)
      expect(service.status().lastRun).toMatchObject({
        status: 'success',
        stand: '2026-11-24T02-00-00Z',
      })

      const restored = tempEnvironment()
      const archiveDir = restored.POSTFUCHS_ARCHIVE_DIR
      const dataDir = restored.POSTFUCHS_DATA_DIR
      expect(
        await restoreBackup({ source: nas.share, archiveDir, dataDir }),
      ).toMatchObject({
        stand: '2026-11-24T02-00-00Z',
        files: 2,
      })
      await expectRestored(archiveDir, dataDir)
      const restoredDatabase = openDatabase(dataDir)
      const restoredService = createBackupService({
        ...restoredDatabase,
        config: loadConfig(restored),
        logger: Fastify().log,
      })
      try {
        expect(restoredService.status().smb).toMatchObject({
          passwordSet: false,
          allowUnencrypted: false,
        })
      } finally {
        restoredDatabase.sqlite.close()
      }
    })

    it.each([
      { mode: 'latest stand', args: [], folder: '' },
      {
        mode: 'selected stand in a subfolder',
        args: ['--stand', '2026-11-23T02-00-00Z'],
        folder: 'Post Fuchs/Archiv',
      },
    ])('restores directly from SMB ($mode)', async ({ args, folder }) => {
      const nas = await smbFixture()
      const backup = await saveStand(nas, folder)
      if (args.length > 0) {
        await writeFile(
          join(backup.config.archiveDir, searchablePath),
          '%PDF-1.4 Erfundener Brief B, neue Texterkennung',
        )
        backup.clock.now = new Date('2026-11-24T02:00:00.000Z')
        await runNow(backup.service)
        expect(backup.service.status().lastRun).toMatchObject({
          status: 'success',
          stand: '2026-11-24T02-00-00Z',
        })
        const latest = JSON.parse(
          await readFile(
            join(
              nas.share,
              folder,
              'postfuchs-sicherung/staende/2026-11-24T02-00-00Z/manifest.json',
            ),
            'utf8',
          ),
        )
        expect(latest.files).toContainEqual({
          path: searchablePath,
          sha256:
            '44c4adbf209628046a404fade6c8ba63ffe0c679b4b85f28ac6ded7f06f22e82',
          size: 47,
        })
      }
      const restored = smbRestore(nas, folder, (line) => {
        if (line === 'Lade 1 von 3 Dateien …') {
          const downloads = readdirSync(restored.dataDir).filter((name) =>
            name.startsWith('.wiederherstellung-download-'),
          )
          expect(downloads).toHaveLength(1)
          expect(
            readdirSync(dirname(restored.dataDir)).filter((name) =>
              name.startsWith('.wiederherstellung-download-'),
            ),
          ).toEqual([])
        }
      })
      await restored.run(...args)

      await expectRestored(restored.archiveDir, restored.dataDir)
      expect(restored.output).toContain('Lade 1 von 3 Dateien …')
      expect(restored.output.join('\n')).toContain(
        'Wiederhergestellt: Stand 2026-11-23T02-00-00Z mit 2 Dateien.',
      )
      expect(restored.warnings).toEqual([])
      expect(await downloadFolders(restored.dataDir)).toEqual([])
      expect(await downloadFolders(dirname(restored.dataDir))).toEqual([])
    })

    it('lists only the finished stand directly from SMB', async () => {
      const nas = await smbFixture()
      await saveStand(nas)
      const stands = join(nas.share, 'postfuchs-sicherung/staende')
      await mkdir(join(stands, '.unfertig-2026-11-24T02-00-00Z'))
      await writeFile(join(stands, '2026-11-25T02-00-00Z'), '')
      const restored = smbRestore(nas)
      await restored.run('--liste')

      expect(restored.output).toEqual([
        'Fertige Stände (neueste zuerst):\n2026-11-23T02-00-00Z',
      ])
      expect(await downloadFolders(dirname(restored.dataDir))).toEqual([])
      await expect(stat(restored.dataDir)).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await expect(stat(restored.archiveDir)).rejects.toMatchObject({
        code: 'ENOENT',
      })
    })

    it('downloads from an unencrypted share only after explicit consent', async () => {
      const nas = await smbFixture()
      await saveStand(nas)
      await nas.restart('off')
      const restored = smbRestore(nas)
      await Promise.all([mkdir(restored.archiveDir), mkdir(restored.dataDir)])

      await expect(restored.run()).rejects.toThrow(
        'oder erlaube die Übertragung mit --unverschluesselt.',
      )
      expect(restored.output).toEqual([])
      expect(restored.warnings).toEqual([])
      expect(await readdir(restored.dataDir)).toEqual([])
      expect(await readdir(restored.archiveDir)).toEqual([])
      expect(await downloadFolders(dirname(restored.dataDir))).toEqual([])

      await restored.run('--unverschluesselt')
      expect(restored.warnings).toEqual([
        'Achtung: Ohne Verschlüsselung gehen deine Briefe lesbar durchs Heimnetz.',
      ])
      await expectRestored(restored.archiveDir, restored.dataDir)
      expect(await downloadFolders(restored.dataDir)).toEqual([])
    })

    it('warns about unencrypted SMB before starting a connection', async () => {
      const nas = await smbFixture()
      await mkdir(join(nas.share, 'postfuchs-sicherung/staende'), {
        recursive: true,
      })
      await mkdir(join(nas.share, 'postfuchs-sicherung/objekte'))
      const restored = smbRestore(nas)
      for (const allow of [true, false]) {
        const directory = join(nas.directory, allow ? 'allowed' : 'required')
        await mkdir(directory)
        const { script, log } = await smbClientWrapper(directory)
        const warnings: string[] = []
        const output: string[] = []
        await runRestoreCommand(
          [
            ...restored.args,
            '--liste',
            ...(allow ? ['--unverschluesselt'] : []),
          ],
          {
            password: nas.password,
            smbPort: nas.port,
            smbclientPath: script,
            output: (line) => output.push(line),
            warning: (line) => {
              expect(existsSync(log)).toBe(false)
              warnings.push(line)
            },
          },
        )
        expect(warnings).toEqual(
          allow
            ? [
                'Achtung: Ohne Verschlüsselung gehen deine Briefe lesbar durchs Heimnetz.',
              ]
            : [],
        )
        expect(existsSync(log)).toBe(true)
        expect(output).toEqual([
          'Die Sicherung enthält noch keinen fertigen Stand.',
        ])
      }
    })

    it('rejects a changed SMB object of the same size before restoring anything', async () => {
      const nas = await smbFixture()
      await saveStand(nas)
      await writeFile(
        join(
          nas.share,
          'postfuchs-sicherung/objekte/8f/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        ),
        '%PDF-1.4 Erfundener Brief C, privat',
      )
      const restored = smbRestore(nas)
      await Promise.all([mkdir(restored.archiveDir), mkdir(restored.dataDir)])

      await expect(restored.run()).rejects.toThrow(
        'Eine Datei der Sicherung ist beschädigt oder fehlt.',
      )
      expect(restored.output).toContain('Lade 1 von 3 Dateien …')
      expect(restored.output.join('\n')).not.toContain('Wiederhergestellt:')
      expect(await readdir(restored.archiveDir)).toEqual([])
      expect(await readdir(restored.dataDir)).toEqual([])
      expect(await downloadFolders(dirname(restored.dataDir))).toEqual([])
    })

    it.each([
      ['ENOSPC', 'Auf der Platte ist nicht genug Platz für den Download.'],
      ['EIO', 'Die heruntergeladene Datei ließ sich nicht schreiben.'],
    ])(
      'reports a local write error (%s) during download',
      async (code, message) => {
        const nas = await smbFixture()
        await saveStand(nas)
        const write = vi.mocked(writeSync)
        const restored = smbRestore(nas, '', (line) => {
          if (line === 'Lade 1 von 3 Dateien …') {
            write.mockImplementationOnce(() => {
              throw Object.assign(new Error('Local write failed'), { code })
            })
          }
        })
        await Promise.all([mkdir(restored.archiveDir), mkdir(restored.dataDir)])

        try {
          await expect(restored.run()).rejects.toMatchObject({ message })
        } finally {
          write.mockReset()
        }
        expect(restored.output).toEqual(['Lade 1 von 3 Dateien …'])
        expect(await readdir(restored.archiveDir)).toEqual([])
        expect(await readdir(restored.dataDir)).toEqual([])
      },
    )

    it.each(['archive', 'data'] as const)(
      'checks free space on the %s disk before downloading',
      async (disk) => {
        const nas = await smbFixture()
        await saveStand(nas)
        const restored = smbRestore(nas)
        await Promise.all([mkdir(restored.archiveDir), mkdir(restored.dataDir)])
        const { stat: actualStat, statfs: actualStatfs } =
          await vi.importActual<typeof fs>('node:fs/promises')
        const devices = vi
          .spyOn(fs, 'stat')
          .mockImplementation(async (path, options) => {
            const info = await actualStat(path, options)
            if (typeof info?.dev === 'bigint')
              info.dev = path === restored.archiveDir ? 2n : 1n
            return info
          })
        const free = vi
          .spyOn(fs, 'statfs')
          .mockImplementation(async (path, options) => {
            const info = await actualStatfs(path, options)
            const full =
              disk === 'archive' ? restored.archiveDir : restored.dataDir
            if (typeof info.bavail === 'bigint') {
              info.bavail = path === full ? 999_999n : 2_000_000n
              info.bsize = 1_000n
            }
            return info
          })
        try {
          await expect(restored.run()).rejects.toThrow(
            'Auf der Platte ist zu wenig Platz für den Download, das Wiederherstellen und 1 GB Reserve.',
          )
        } finally {
          devices.mockRestore()
          free.mockRestore()
        }
        expect(restored.output).toEqual([])
        expect(await readdir(restored.archiveDir)).toEqual([])
        expect(await readdir(restored.dataDir)).toEqual([])
      },
    )

    it('clears only abandoned restore downloads before downloading the stand', async () => {
      const nas = await smbFixture()
      await saveStand(nas)
      const restored = smbRestore(nas)
      const base = restored.dataDir
      await mkdir(base)
      const sibling = join(
        dirname(base),
        '.wiederherstellung-download-1760000000000-412345abcdef',
      )
      await mkdir(sibling)
      const old = await seedOldDownloads(
        base,
        join(dirname(base), 'andere-briefe'),
      )
      const active = join(
        base,
        '.wiederherstellung-download-1760000000000-312345abcdef',
      )
      await mkdir(active)
      const release = acquireArchiveLock(active)
      try {
        await restored.run()
        expect(restored.output.join('\n')).toContain(
          'Wiederhergestellt: Stand 2026-11-23T02-00-00Z mit 2 Dateien.',
        )
        await expectOldDownloadsRemoved(old)
        expect((await stat(active)).isDirectory()).toBe(true)
        expect((await stat(sibling)).isDirectory()).toBe(true)
      } finally {
        release()
      }
    })

    it.each(['archive', 'data'] as const)(
      'checks the %s lock before SMB access',
      async (folder) => {
        const nas = await smbFixture()
        const restored = smbRestore(nas, 'Fehlt')
        const other = join(dirname(restored.dataDir), 'Anderer Ordner')
        await Promise.all([
          mkdir(restored.archiveDir),
          mkdir(restored.dataDir),
          mkdir(other),
        ])
        const release =
          folder === 'archive'
            ? acquireFolderLocks(restored.archiveDir, other)
            : acquireFolderLocks(other, restored.dataDir)
        try {
          await expect(restored.run()).rejects.toThrow(
            'PostFuchs läuft noch (oder ein anderer Vorgang nutzt das Archiv oder den Datenordner). Bitte beende PostFuchs vor dem Wiederherstellen.',
          )
          expect(restored.output).toEqual([])
          expect(await downloadFolders(restored.dataDir)).toEqual([])
        } finally {
          release()
        }
      },
    )

    it.each([
      { signal: 'SIGINT', phase: 'download', prefix: 'Lade ' },
      { signal: 'SIGTERM', phase: 'download', prefix: 'Lade ' },
      { signal: 'SIGINT', phase: 'restore', prefix: '… ' },
      { signal: 'SIGTERM', phase: 'restore', prefix: '… ' },
    ] as const)(
      'handles $signal during $phase',
      async ({ signal, phase, prefix }) => {
        const nas = await smbFixture()
        await saveStand(nas)
        const restored = smbRestore(nas)
        await Promise.all([mkdir(restored.archiveDir), mkdir(restored.dataDir)])
        const entry = new URL('../src/restore.ts', import.meta.url).href
        const result = await new Promise((resolve) => {
          const child = execFile(
            process.execPath,
            [
              '--import',
              'tsx',
              '--input-type=module',
              '--eval',
              `
            import { runRestoreCommand } from ${JSON.stringify(entry)}
            let signalled = false
            try {
              await runRestoreCommand(${JSON.stringify(restored.args)}, {
                smbPort: ${nas.port},
                output(line) {
                  console.log(line)
                  if (!signalled && line.startsWith(${JSON.stringify(prefix)})) {
                    signalled = true
                    process.emit(${JSON.stringify(signal)})
                  }
                },
              })
            } catch (error) {
              console.error(error.message)
              process.exitCode = 1
            }
          `,
            ],
            {
              env: {
                PATH: process.env.PATH,
                TMPDIR: process.env.TMPDIR,
                ...restored.env,
              },
              timeout: 10_000,
              killSignal: 'SIGKILL',
            },
            (error, stdout, stderr) =>
              resolve({ code: error?.code, stdout, stderr }),
          )
          child.stdin!.on('error', () => {})
          child.stdin!.end(nas.password + '\n')
        })
        if (phase === 'download') {
          expect(result).toEqual({
            code: 1,
            stdout: 'Lade 1 von 3 Dateien …\n',
            stderr: 'Wiederherstellen abgebrochen.\n',
          })
          expect(await readdir(restored.archiveDir)).toEqual([])
          expect(await readdir(restored.dataDir)).toEqual([])
        } else {
          expect(result).toMatchObject({ code: undefined, stderr: '' })
          expect(result).toHaveProperty(
            'stdout',
            expect.stringContaining(
              'Wiederhergestellt: Stand 2026-11-23T02-00-00Z mit 2 Dateien.',
            ),
          )
          await expectRestored(restored.archiveDir, restored.dataDir)
          expect(await downloadFolders(restored.dataDir)).toEqual([])
        }
      },
    )

    it('refuses a server without encryption before writing anything without consent', async () => {
      const nas = await smbFixture({ encryption: 'off' })
      const { service, accountId } = await backupService(nas.port)
      await service.updateSettings(settings(nas), accountId)
      await service.updateSettings({ enabled: true }, accountId)

      expect.soft(await service.check()).toEqual({
        ok: false,
        errorKind: 'encryption-unavailable',
      })
      expect(service.status().notice).toBeNull()
      await runNow(service)

      expect(service.status().lastRun).toMatchObject({
        status: 'failed',
        errorKind: 'encryption-unavailable',
      })
      expect(await readdir(nas.share)).toEqual([])
    }, 20_000)

    it('backs up without encryption after consent is saved for the device', async () => {
      const nas = await smbFixture({ encryption: 'off' })
      const { service, accountId } = await backupService(nas.port)
      const update = settings(nas)
      await service.updateSettings(update, accountId)
      await service.updateSettings({ enabled: true }, accountId)
      const saved = await service.updateSettings(
        {
          ...update,
          smb: { ...update.smb, password: '', allowUnencrypted: true },
        },
        accountId,
      )
      expect(saved.smb).toMatchObject({ allowUnencrypted: true })

      expect(await service.check()).toEqual({ ok: true, errorKind: null })
      await runNow(service)

      expect(service.status().lastRun).toMatchObject({
        status: 'success',
        errorKind: null,
      })
      expect(
        await readdir(join(nas.share, 'postfuchs-sicherung/staende')),
      ).toEqual(['2026-11-23T02-00-00Z'])
    })

    it.each(['consent', 'password'] as const)(
      'interrupts an active SMB backup before saving settings returns (%s)',
      async (change) => {
        const nas = await smbFixture({ encryption: 'off' })
        const { script, log } = await smbClientWrapper(nas.directory, {
          commandPrefix: 'put ',
          ms: 1_500,
        })
        const backup = await backupService(nas.port, script)
        const { service, accountId } = backup
        await seedArchive(backup)
        const update = settings(nas)
        await service.updateSettings(update, accountId)
        await service.updateSettings({ enabled: true }, accountId)
        const allowed = { ...update.smb, password: '', allowUnencrypted: true }
        await service.updateSettings({ ...update, smb: allowed }, accountId)

        expect(service.runNow()).toBe('started')
        let callsBeforeUpdate = 0
        await vi.waitFor(
          async () => {
            const calls = await readSmbInvocations(log)
            expect(calls.at(-1)?.command).toMatch(/^put /u)
            callsBeforeUpdate = calls.length
          },
          { timeout: 8_000 },
        )
        const saved = await service.updateSettings(
          {
            ...update,
            smb:
              change === 'consent'
                ? { ...allowed, allowUnencrypted: false }
                : { ...allowed, password: 'Erfundenes-Neues-SMB-Passwort-8' },
          },
          accountId,
        )

        expect(saved.running).toBeNull()
        expect(saved.lastRun).toMatchObject({
          status: 'failed',
          errorKind: 'interrupted',
        })
        if (change === 'consent')
          expect(saved.smb?.allowUnencrypted).toBe(false)
        await service.idle()
        expect((await readSmbInvocations(log)).length - callsBeforeUpdate).toBe(
          0,
        )
        const stands = await readdir(
          join(nas.share, 'postfuchs-sicherung/staende'),
        )
        expect(stands.filter((name) => !name.startsWith('.unfertig-'))).toEqual(
          [],
        )
      },
    )

    it('keeps a published stand as a success but stops its follow-up work when access changes', async () => {
      const nas = await smbFixture()
      const { script, log } = await smbClientWrapper(nas.directory, {
        commandPrefix: 'ls postfuchs-sicherung/staende/*',
        ms: 1_500,
      })
      const backup = await backupService(nas.port, script)
      const { service, accountId } = backup
      await seedArchive(backup)
      const update = settings(nas)
      await service.updateSettings(update, accountId)
      await service.updateSettings({ enabled: true }, accountId)
      expect(service.runNow()).toBe('started')
      let callsBeforeUpdate = 0
      await vi.waitFor(
        async () => {
          const calls = await readSmbInvocations(log)
          expect(calls.at(-1)?.command).toBe('ls postfuchs-sicherung/staende/*')
          expect(service.status().lastRun).toMatchObject({
            stand: '2026-11-23T02-00-00Z',
            status: 'success',
          })
          callsBeforeUpdate = calls.length
        },
        { timeout: 45_000 },
      )
      const saved = await service.updateSettings(
        {
          ...update,
          smb: { ...update.smb, share: 'Andere Sicherung', password: '' },
        },
        accountId,
      )
      expect(saved.running).toBeNull()
      expect(saved.lastRun).toMatchObject({
        stand: '2026-11-23T02-00-00Z',
        status: 'success',
        errorKind: null,
      })
      expect((await readSmbInvocations(log)).length - callsBeforeUpdate).toBe(0)
      expect(
        await readdir(join(nas.share, 'postfuchs-sicherung/staende')),
      ).toEqual(['2026-11-23T02-00-00Z'])
    }, 60_000)

    it('fails and shows a notice when a previously encrypted server stops encrypting', async () => {
      const nas = await smbFixture()
      const { service, accountId, clock } = await backupService(nas.port)
      const update = settings(nas)
      await service.updateSettings(update, accountId)
      await service.updateSettings({ enabled: true }, accountId)
      await runNow(service)
      expect(service.status().lastRun).toMatchObject({
        status: 'success',
        errorKind: null,
      })
      const stands = join(nas.share, 'postfuchs-sicherung/staende')
      expect(await readdir(stands)).toEqual(['2026-11-23T02-00-00Z'])

      await nas.restart('off')
      clock.now = new Date('2026-11-27T02:00:00.000Z')
      await runNow(service)

      expect(service.status().lastRun).toMatchObject({
        status: 'failed',
        errorKind: 'encryption-unavailable',
      })
      expect(await readdir(stands)).toEqual(['2026-11-23T02-00-00Z'])
      expect(service.status().notice).toEqual({
        kind: 'encryption-unavailable',
        lastSuccessAt: '2026-11-23T02:00:00.000Z',
      })
      expect(service.status().nextAttemptAt).toBe('2026-11-28T02:00:00.000Z')

      clock.now = new Date('2026-11-27T02:01:00.000Z')
      const changed = await service.updateSettings(
        {
          ...update,
          smb: { ...update.smb, path: 'Anderer Ordner', password: '' },
        },
        accountId,
      )
      expect(changed.notice).toBeNull()
    })
  },
)

it('clears abandoned SMB downloads and database copies when the backup service starts', async () => {
  const { config, service } = await backupService()
  const old = await seedOldDownloads(
    config.dataDir,
    join(dirname(config.dataDir), 'andere-briefe'),
  )
  const copy = join(config.dataDir, '.sicherung-0123456789abcdef.sqlite')
  await writeFile(copy, 'Erfundene Datenbankkopie')

  await service.start()

  await expectOldDownloadsRemoved(old)
  await expect(stat(copy)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps the password and consent for a different share but clears both for a new address', async () => {
  const { service, accountId, clock, sqlite } = await backupService()
  const update = settings()
  await service.updateSettings(update, accountId)
  await service.updateSettings({ enabled: true }, accountId)
  const confirmed = { ...update.smb, password: '', allowUnencrypted: true }
  await service.updateSettings({ ...update, smb: confirmed }, accountId)

  clock.now = new Date('2026-11-24T02:00:00.000Z')
  const otherShare = { ...confirmed, share: 'Andere Sicherung' }
  expect(
    (await service.updateSettings({ ...update, smb: otherShare }, accountId))
      .smb,
  ).toMatchObject({
    share: 'Andere Sicherung',
    passwordSet: true,
    allowUnencrypted: true,
  })
  expect(
    sqlite.prepare('SELECT access_changed_at FROM backup_settings').get(),
  ).toEqual({
    access_changed_at: '2026-11-24T02:00:00.000Z',
  })
  expect(
    (
      await service.updateSettings(
        {
          ...update,
          smb: { ...otherShare, host: 'localhost' },
        },
        accountId,
      )
    ).smb,
  ).toMatchObject({
    host: 'localhost',
    passwordSet: false,
    allowUnencrypted: false,
  })
})

it('rejects a public address and never includes the SMB password in status', async () => {
  const { service, accountId } = await backupService()
  const update = settings()
  const save = () =>
    service.updateSettings(
      {
        ...update,
        smb: { ...update.smb, host: '192.0.2.10' },
      },
      accountId,
    )
  await expect(save()).rejects.toBeInstanceOf(BackupSettingsError)
  await expect(save()).rejects.toThrow(
    'PostFuchs sichert nur auf ein Gerät im Heimnetz (etwa 192.168.x.y). Diese Adresse liegt außerhalb.',
  )
  expect(service.status().smb).toBeNull()
  await service.updateSettings(update, accountId)
  await service.updateSettings({ enabled: true }, accountId)
  const status = service.status()
  expect(backupStatusSchema.parse(status).smb).toEqual({
    host: '127.0.0.1',
    share: 'Sicherung',
    path: '',
    username: 'sicherung',
    passwordSet: true,
    allowUnencrypted: false,
  })
  expect(JSON.stringify(status)).not.toContain('Erfundenes-SMB-Passwort-7')
})

it('shows a notice when the saved SMB password cannot be read', async () => {
  const { service, accountId, sqlite } = await backupService()
  await service.updateSettings(settings(), accountId)
  await service.updateSettings({ enabled: true }, accountId)
  sqlite
    .prepare("UPDATE backup_settings SET smb_password_encrypted = 'invalid'")
    .run()

  expect(service.status().notice).toEqual({
    kind: 'password-unreadable',
    lastSuccessAt: null,
  })
  expect(await service.check()).toEqual({
    ok: false,
    errorKind: 'password-unreadable',
  })
})
