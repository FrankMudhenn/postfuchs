import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { backupStatusSchema, trashActionResultSchema } from '@postfuchs/shared'
import { restoreBackup } from '../../src/backup/restore.js'
import { ArchiveError, type householdClient } from './run.js'

type Send = ReturnType<typeof householdClient>['send']

export async function folderBytes(
  path: string,
  signal?: AbortSignal,
): Promise<number> {
  let total = 0
  for await (const entry of await opendir(path)) {
    signal?.throwIfAborted()
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await folderBytes(child, signal)
    if (entry.isFile()) total += (await lstat(child)).size
  }
  return total
}

export function documentCount(sqlite: Database.Database) {
  return sqlite
    .prepare<[], number>('SELECT count(*) FROM document')
    .pluck()
    .get()!
}

export async function measureBackup(
  send: Send,
  sqlite: Database.Database,
  backupDir: string,
  work: string,
  folderOnOtherDrive: boolean,
  signal: AbortSignal,
) {
  const count = documentCount(sqlite)
  const target = { target: 'ordner', sftp: null, smb: null } as const
  await send('PUT', '/api/backup/settings', 200, target)
  await send('PATCH', '/api/backup/settings', 200, { enabled: true })

  async function run(name: string) {
    const started = performance.now()
    const timeoutMs = 10 * 60_000
    const accepted = backupStatusSchema.parse(
      (await send('POST', '/api/backup/run', 202)).json<unknown>(),
    )
    while (performance.now() - started < timeoutMs) {
      const status = backupStatusSchema.parse(
        (await send('GET', '/api/backup', 200)).json<unknown>(),
      )
      if (status.running === null) {
        const last = status.lastRun
        if (
          !last ||
          !accepted.running ||
          last.startedAt !== accepted.running.startedAt ||
          last.status !== 'success' ||
          last.stand === null
        )
          throw new ArchiveError(
            `Sicherung (${name}): ${last?.errorKind ?? 'kein erfolgreicher Lauf'}.`,
          )
        return {
          name,
          ms: performance.now() - started,
          stand: last.stand,
          status: last.status,
          files: last.files,
          uploadedFiles: last.uploadedFiles,
          uploadedBytes: last.uploadedBytes,
          skippedFiles: last.skippedFiles,
          damagedCopies: last.damagedCopies,
          repairedCopies: last.repairedCopies,
          directoryBytes: await folderBytes(backupDir, signal),
        }
      }
      await delay(20, undefined, { signal })
    }
    throw new ArchiveError(
      `Sicherung (${name}): Zeitgrenze von 10 Minuten überschritten.`,
    )
  }

  const initial = await run('Erster Lauf')
  const unchanged = await run('Ohne Briefänderung')
  const id = sqlite
    .prepare<[], number>(
      `
    SELECT id FROM document WHERE deleted_at IS NULL
    ORDER BY (analysis_status = 'complete') DESC, id DESC LIMIT 1
  `,
    )
    .pluck()
    .get()
  if (id === undefined)
    throw new ArchiveError('Kein Brief für die Änderung vorhanden.')
  const moved = trashActionResultSchema.parse(
    (await send('POST', '/api/trash', 200, { ids: [id] })).json<unknown>(),
  )
  if (moved.count !== 1)
    throw new ArchiveError(
      'Die Sicherungsprobe konnte keinen Brief in den Papierkorb legen.',
    )
  const changed = await run('Nach Verschieben in den Papierkorb')

  const archiveDir = join(work, 'restore-archiv')
  const dataDir = join(work, 'restore-db')
  const started = performance.now()
  signal.throwIfAborted()
  const restored = await restoreBackup({
    source: backupDir,
    archiveDir,
    dataDir,
    stand: changed.stand,
  })
  signal.throwIfAborted()
  const ms = performance.now() - started
  const restoredDb = new Database(join(dataDir, 'postfuchs.sqlite'), {
    readonly: true,
    fileMustExist: true,
  })
  try {
    const documents = documentCount(restoredDb)
    const trashed = restoredDb
      .prepare<[number], number>(
        'SELECT count(*) FROM document WHERE id = ? AND deleted_at IS NOT NULL',
      )
      .pluck()
      .get(id)
    if (documents !== count || trashed !== 1 || restored.missingOriginals !== 0)
      throw new ArchiveError(
        'Der wiederhergestellte Bestand ist unvollständig.',
      )
    return {
      folderOnOtherDrive,
      runs: [initial, unchanged, changed],
      readBackShare: null,
      readBackNote:
        'Der Sicherungsstatus meldet Schäden und Reparaturen, aber keine Dauer für das Nachlesen und Prüfen.',
      restore: {
        ms,
        documents,
        expectedDocuments: count,
        changedLetterInTrash: true,
        files: restored.files,
        archiveBytes: await folderBytes(archiveDir, signal),
        databaseBytes: await folderBytes(dataDir, signal),
      },
    }
  } finally {
    restoredDb.close()
  }
}
