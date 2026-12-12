import { existsSync, readdirSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { folderTarget } from '../src/backup/folder-target.js'
import { restoreBackup, undoRestore } from '../src/backup/restore.js'
import { runBackup } from '../src/backup/run.js'
import { DataFileError } from '../src/auth/secret.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { userAccounts } from '../src/db/schema.js'
import { tempEnvironment } from './fixtures.js'

// The file system is the dependency that fails here: renaming one file at a
// time, a restore can be stopped between any two steps.
const failRename = vi.hoisted(() => ({
  when: undefined as ((from: string, to: string) => boolean) | undefined,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  const rename: typeof original.rename = async (from, to) => {
    if (failRename.when?.(String(from), String(to)))
      throw Object.assign(new Error('simulated'), { code: 'EIO' })
    return original.rename(from, to)
  }
  return { ...original, rename, default: { ...original, rename } }
})

/** An installation with one account, and a backup of another one. */
async function installationAndBackup() {
  const backedUp = loadConfig(tempEnvironment())
  const before = openDatabase(backedUp.dataDir)
  before.db
    .insert(userAccounts)
    .values({
      username: 'berta',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
      displayName: 'Berta',
    })
    .run()
  const target = join(backedUp.dataDir, '..', 'ziel')
  await fs.mkdir(target)
  const session = await folderTarget({
    root: target,
    otherDrivesThan: [],
  }).open()
  await runBackup({
    sqlite: before.sqlite,
    db: before.db,
    archiveDir: backedUp.archiveDir,
    dataDir: backedUp.dataDir,
    session,
    retention: { days: 14, weeks: 0, months: 0, years: 0 },
    loadReadBack: () => ({ prefix: '0', damaged: new Set() }),
    now: () => new Date('2026-11-23T03:00:00.000Z'),
  })
  before.sqlite.close()

  const installed = loadConfig(tempEnvironment())
  const running = openDatabase(installed.dataDir)
  running.db
    .insert(userAccounts)
    .values({
      username: 'anna',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
      displayName: 'Anna',
    })
    .run()
  return { target, installed, running }
}

function usernames(dataDir: string) {
  const { sqlite } = openDatabase(dataDir)
  try {
    return sqlite
      .prepare<[], string>('SELECT username FROM user_account')
      .pluck()
      .all()
  } finally {
    sqlite.close()
  }
}

describe('an interrupted restore', () => {
  it('puts the database back when moving one of its files aside fails', async () => {
    const { target, installed, running } = await installationAndBackup()
    // Still open: the WAL file is there and has to be moved too.
    expect(existsSync(join(installed.dataDir, 'postfuchs.sqlite-wal'))).toBe(
      true,
    )
    running.sqlite.pragma('wal_checkpoint(TRUNCATE)')
    running.sqlite.close()
    await fs.writeFile(join(installed.dataDir, 'postfuchs.sqlite-wal'), '')
    failRename.when = (from) => from.endsWith('postfuchs.sqlite-wal')
    try {
      await expect(
        restoreBackup({
          source: target,
          archiveDir: installed.archiveDir,
          dataDir: installed.dataDir,
          overwrite: true,
        }),
      ).rejects.toThrow()
    } finally {
      failRename.when = undefined
    }
    expect(usernames(installed.dataDir)).toEqual(['anna'])
  })

  it('never lets PostFuchs start on an empty database after it stopped halfway', async () => {
    const { target, installed, running } = await installationAndBackup()
    running.sqlite.close()
    // The restored database never gets its name, and nothing can be put back
    // (as if the process ended right after moving the old one aside).
    failRename.when = (from, to) =>
      to.endsWith('postfuchs.sqlite') || /\.vor-wiederherstellung-/u.test(from)
    try {
      await expect(
        restoreBackup({
          source: target,
          archiveDir: installed.archiveDir,
          dataDir: installed.dataDir,
          overwrite: true,
        }),
      ).rejects.toThrow()
    } finally {
      failRename.when = undefined
    }
    expect(existsSync(join(installed.dataDir, 'postfuchs.sqlite'))).toBe(false)
    expect(() => openDatabase(installed.dataDir)).toThrow(DataFileError)
    expect(readdirSync(installed.dataDir)).not.toContain('postfuchs.sqlite')

    // Without --ueberschreiben, the folder counts as one with a database.
    await expect(
      restoreBackup({
        source: target,
        archiveDir: installed.archiveDir,
        dataDir: installed.dataDir,
      }),
    ).rejects.toThrow('Im Datenordner liegt schon eine Datenbank.')

    // A second attempt that fails as well leaves the start refused.
    failRename.when = (_from, to) => to.endsWith('postfuchs.sqlite')
    try {
      await expect(
        restoreBackup({
          source: target,
          archiveDir: installed.archiveDir,
          dataDir: installed.dataDir,
          overwrite: true,
        }),
      ).rejects.toThrow()
    } finally {
      failRename.when = undefined
    }
    expect(() => openDatabase(installed.dataDir)).toThrow(DataFileError)

    // Restoring again finishes the job.
    await restoreBackup({
      source: target,
      archiveDir: installed.archiveDir,
      dataDir: installed.dataDir,
      overwrite: true,
    })
    expect(usernames(installed.dataDir)).toEqual(['berta'])
    // Nothing of the database of before is left.
    expect(
      readdirSync(installed.dataDir).filter((name) =>
        name.includes('vor-wiederherstellung'),
      ),
    ).toEqual([])
  })

  it('lets PostFuchs start on its database when a restore stops before the swap', async () => {
    const { target, installed, running } = await installationAndBackup()
    running.sqlite.close()
    // The database copy in the backup is damaged: the restore stops before
    // anything of the installation is touched.
    const stands = join(target, 'postfuchs-sicherung', 'staende')
    const [stand] = await fs.readdir(stands)
    const manifest = JSON.parse(
      await fs.readFile(join(stands, stand!, 'manifest.json'), 'utf8'),
    ) as { database: { sha256: string; size: number } }
    const sha = manifest.database.sha256
    await fs.writeFile(
      join(target, 'postfuchs-sicherung', 'objekte', sha.slice(0, 2), sha),
      Buffer.alloc(manifest.database.size),
    )
    await expect(
      restoreBackup({
        source: target,
        archiveDir: installed.archiveDir,
        dataDir: installed.dataDir,
        overwrite: true,
      }),
    ).rejects.toThrow('beschädigt')
    expect(usernames(installed.dataDir)).toEqual(['anna'])
  })

  it('puts the database of before back without the backup', async () => {
    const { target, installed, running } = await installationAndBackup()
    running.sqlite.close()
    failRename.when = (from, to) =>
      to.endsWith('postfuchs.sqlite') || /\.vor-wiederherstellung-/u.test(from)
    try {
      await expect(
        restoreBackup({
          source: target,
          archiveDir: installed.archiveDir,
          dataDir: installed.dataDir,
          overwrite: true,
        }),
      ).rejects.toThrow()
    } finally {
      failRename.when = undefined
    }
    expect(() => openDatabase(installed.dataDir)).toThrow(DataFileError)

    await expect(
      undoRestore({
        archiveDir: installed.archiveDir,
        dataDir: installed.dataDir,
      }),
    ).resolves.toEqual({ result: 'put-back' })
    expect(usernames(installed.dataDir)).toEqual(['anna'])
    // Nothing left to undo.
    await expect(
      undoRestore({
        archiveDir: installed.archiveDir,
        dataDir: installed.dataDir,
      }),
    ).rejects.toThrow('kein unterbrochenes Wiederherstellen')
  })

  it('keeps the WAL file of the database of before when undoing', async () => {
    const { installed, running } = await installationAndBackup()
    // A change only in the WAL file yet (PostFuchs was not shut down
    // cleanly): copied as it lies on disk, as after a power cut.
    running.sqlite.pragma('wal_autocheckpoint = 0')
    running.db
      .insert(userAccounts)
      .values({
        username: 'carla',
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
        displayName: 'Carla',
      })
      .run()
    const crashed = join(installed.dataDir, '..', 'abgebrochen')
    await fs.mkdir(crashed)
    for (const name of ['postfuchs.sqlite', 'postfuchs.sqlite-wal'])
      await fs.copyFile(join(installed.dataDir, name), join(crashed, name))
    running.sqlite.close()
    // The restore stopped right after moving the database aside.
    await fs.rename(
      join(crashed, 'postfuchs.sqlite'),
      join(crashed, 'postfuchs.sqlite.vor-wiederherstellung-0123456789ab'),
    )
    await fs.writeFile(join(crashed, 'wiederherstellung-laeuft'), '')

    await expect(
      undoRestore({ archiveDir: installed.archiveDir, dataDir: crashed }),
    ).resolves.toEqual({ result: 'put-back' })
    expect(usernames(crashed)).toEqual(['anna', 'carla'])
  })

  it('goes on undoing after putting one file back failed', async () => {
    const { installed, running } = await installationAndBackup()
    running.sqlite.pragma('wal_autocheckpoint = 0')
    running.db
      .insert(userAccounts)
      .values({
        username: 'carla',
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$erfunden$erfunden',
        displayName: 'Carla',
      })
      .run()
    const crashed = join(installed.dataDir, '..', 'abgebrochen')
    await fs.mkdir(crashed)
    // The restore had moved the database and its WAL file aside.
    for (const name of ['postfuchs.sqlite', 'postfuchs.sqlite-wal'])
      await fs.copyFile(
        join(installed.dataDir, name),
        join(crashed, `${name}.vor-wiederherstellung-0123456789ab`),
      )
    running.sqlite.close()
    await fs.writeFile(join(crashed, 'wiederherstellung-laeuft'), '')

    failRename.when = (from) =>
      /postfuchs\.sqlite-wal\.vor-wiederherstellung-/u.test(from)
    try {
      await expect(
        undoRestore({ archiveDir: installed.archiveDir, dataDir: crashed }),
      ).rejects.toThrow()
    } finally {
      failRename.when = undefined
    }
    await expect(
      undoRestore({ archiveDir: installed.archiveDir, dataDir: crashed }),
    ).resolves.toEqual({ result: 'put-back' })
    expect(usernames(crashed)).toEqual(['anna', 'carla'])
  })
})
