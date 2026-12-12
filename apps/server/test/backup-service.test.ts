import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { backupStatusSchema, type BackupRetention } from '@postfuchs/shared'
import Database from 'better-sqlite3'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import * as folderBackup from '../src/backup/folder-target.js'
import { restoreBackup } from '../src/backup/restore.js'
import * as sftpBackup from '../src/backup/sftp-target.js'
import { loadConfig } from '../src/config.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import { fakeNas, type FakeNasOptions } from './nas-fixture.js'

const userPassword = 'erfundenes-Passwort-1'

/**
 * A date and time in November 2026 on the clock in Berlin (the default time
 * zone the schedule counts in, #84), whatever the time zone of the test run:
 * Berlin is one hour ahead of UTC then.
 */
const local = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 10, day, hour - 1, minute))

async function backupApp(
  options: {
    environment?: Record<string, string>
    start?: Date
    analysis?: boolean
    listen?: boolean
    sftpOperationMs?: number
  } = {},
) {
  const environment = options.environment ?? tempEnvironment()
  const config = loadConfig(environment)
  const clock = { now: options.start ?? local(23, 3) }
  const logs: string[] = []
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { start: options.analysis ?? false },
      now: () => clock.now,
      logStream: new Writable({
        write(chunk, _encoding, callback) {
          logs.push(String(chunk))
          callback()
        },
      }),
      backup: {
        tickMs: 0,
        folderOnOtherDrive: false,
        hostKeyTimeoutMs: 5_000,
        sftpOperationMs: options.sftpOperationMs,
      },
    },
  )
  onTestFinished(() => app.close())
  if (options.listen === false) await app.ready()
  else await app.listen({ port: 0, host: '127.0.0.1' })
  const api = apiClient(app)
  await api.signUp('anna', userPassword)
  return { app, api, config, clock, logs, environment }
}

type Context = Awaited<ReturnType<typeof backupApp>>
type Nas = Awaited<ReturnType<typeof fakeNas>>

function sftpSettings(nas: Nas, overrides: Record<string, unknown> = {}) {
  return {
    target: 'sftp',
    sftp: {
      host: '127.0.0.1',
      port: nas.port,
      username: nas.username,
      path: '/Sicherung',
      password: nas.password,
    },
    smb: null,
    ...overrides,
  }
}

async function status(context: Context) {
  const response = await context.api.send('GET', '/api/backup')
  expect(response.statusCode).toBe(200)
  return backupStatusSchema.parse(response.json())
}

/** Saves the settings for `nas`, fetches and confirms its key. */
async function setUp(context: Context, nas: Nas) {
  mkdirSync(nas.local('/Sicherung'), { recursive: true })
  const saved = await context.api.send(
    'PUT',
    '/api/backup/settings',
    sftpSettings(nas),
  )
  expect(saved.statusCode).toBe(200)
  expect(
    (
      await context.api.send('PATCH', '/api/backup/settings', {
        enabled: true,
      })
    ).statusCode,
  ).toBe(200)
  const key = await context.api.send('POST', '/api/backup/host-key/fetch')
  expect(key.statusCode).toBe(200)
  const confirmed = await context.api.send(
    'POST',
    '/api/backup/host-key/confirm',
    { fingerprint: nas.fingerprint },
  )
  expect(confirmed.statusCode).toBe(200)
}

async function runNow(context: Context) {
  const response = await context.api.send('POST', '/api/backup/run')
  await context.app.backupService.idle()
  return response
}

const standsOn = (nas: Nas) =>
  readdirSync(nas.local('/Sicherung/postfuchs-sicherung/staende')).sort()

describe('reading back SFTP objects', () => {
  const hash =
    '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
  const original = `2026/11/${hash}/original.pdf`
  const object = `/Sicherung/postfuchs-sicherung/objekte/8f/${hash}`
  const found = {
    sha256: '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
    found_at: '2026-11-23T02:00:00.000Z',
  }

  async function setupReadBack(
    extensions?: Pick<FakeNasOptions, 'posixRename' | 'fsync'>,
  ) {
    const context = await backupApp()
    const nas = await fakeNas(extensions)
    await setUp(context, nas)
    const archiveFile = join(context.config.archiveDir, original)
    mkdirSync(join(context.config.archiveDir, '2026/11', hash), {
      recursive: true,
    })
    writeFileSync(archiveFile, '%PDF-1.4 Erfundener Brief B, privat')
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).lastRun?.status).toBe('success')
    writeFileSync(nas.local(object), '%PDF-1.4 Erfundener Brief X, privat')
    const db = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    const scan = async () => {
      db.prepare('UPDATE backup_read_back SET prefix = ?').run('7')
      expect((await runNow(context)).statusCode).toBe(202)
      return status(context)
    }
    const findings = () =>
      db.prepare('SELECT sha256, found_at FROM backup_damaged_copy').all()
    return { context, nas, archiveFile, db, scan, findings }
  }

  it.each([34, 36])(
    'leaves a %s-byte announcement for a 35-byte file unverified',
    async (size) => {
      const { nas, archiveFile, db, scan, findings } = await setupReadBack()
      rmSync(archiveFile)
      nas.state.reportedSizes.set(object, size)
      expect((await scan()).lastRun).toMatchObject({
        status: 'success',
        damagedCopies: 0,
        repairedCopies: 0,
      })
      expect(findings()).toEqual([])

      db.prepare(
        'INSERT INTO backup_damaged_copy (target, sha256, found_at) VALUES (?, ?, ?)',
      ).run(
        `sftp:127.0.0.1:${nas.port}:/Sicherung`,
        hash,
        '2026-11-21T03:00:00.000Z',
      )
      expect((await scan()).lastRun).toMatchObject({
        status: 'success',
        damagedCopies: 0,
        repairedCopies: 0,
      })
      expect(findings()).toEqual([
        {
          sha256:
            '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
          found_at: '2026-11-21T03:00:00.000Z',
        },
      ])
      expect(readFileSync(nas.local(object), 'utf8')).toBe(
        '%PDF-1.4 Erfundener Brief X, privat',
      )
    },
    20_000,
  )

  it.each([
    { posixRename: false, fsync: true, repaired: 0 },
    { posixRename: true, fsync: false, repaired: 0 },
    { posixRename: true, fsync: true, repaired: 1 },
  ])(
    'requires both SFTP extensions (posix-rename: $posixRename, fsync: $fsync)',
    async ({ posixRename, fsync, repaired }) => {
      const { nas, scan, findings } = await setupReadBack({
        posixRename,
        fsync,
      })
      const result = await scan()
      expect(result.lastRun).toMatchObject({
        status: 'success',
        damagedCopies: 1,
        repairedCopies: repaired,
      })
      expect(nas.state.atomicReplacements).toBe(repaired)
      expect(nas.state.removedFiles).toEqual([])
      expect(
        readdirSync(
          nas.local('/Sicherung/postfuchs-sicherung/objekte/8f'),
        ).filter((name) => name.startsWith('.tmp-')),
      ).toEqual([])
      expect(findings()).toEqual(repaired ? [] : [found])
      expect(readFileSync(nas.local(object), 'utf8')).toBe(
        repaired
          ? '%PDF-1.4 Erfundener Brief B, privat'
          : '%PDF-1.4 Erfundener Brief X, privat',
      )
    },
    20_000,
  )

  it('keeps a damaged copy when the advertised SFTP fsync fails during repair', async () => {
    const { nas, scan, findings } = await setupReadBack({
      posixRename: true,
      fsync: true,
    })
    const repairTemporary =
      /^\/Sicherung\/postfuchs-sicherung\/objekte\/8f\/\.tmp-2026-11-23T02-00-00Z-2-[0-9a-f]{12}$/u
    const rejected = vi.fn()
    nas.state.failFsync = (path) => {
      if (!repairTemporary.test(path)) return false
      if (
        readFileSync(nas.local(path), 'utf8') !==
        '%PDF-1.4 Erfundener Brief B, privat'
      )
        return false
      rejected(path)
      return true
    }

    expect((await scan()).lastRun).toMatchObject({
      status: 'success',
      damagedCopies: 1,
      repairedCopies: 0,
    })
    expect(rejected).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(repairTemporary),
    )
    expect(nas.state.atomicReplacements).toBe(0)
    expect(readFileSync(nas.local(object))).toEqual(
      Buffer.from('%PDF-1.4 Erfundener Brief X, privat'),
    )
    expect(nas.state.removedFiles).toEqual([
      expect.stringMatching(repairTemporary),
    ])
    expect(
      readdirSync(
        nas.local('/Sicherung/postfuchs-sicherung/objekte/8f'),
      ).filter((name) => name.startsWith('.tmp-')),
    ).toEqual([])
    expect(findings()).toEqual([found])
  }, 20_000)

  it('discards the temporary SFTP copy if the repair source changes', async () => {
    const { nas, archiveFile, scan, findings } = await setupReadBack({
      posixRename: true,
      fsync: true,
    })
    const originalTarget = sftpBackup.sftpTarget
    const target = vi
      .spyOn(sftpBackup, 'sftpTarget')
      .mockImplementation((options) => ({
        async open(signal) {
          const session = await originalTarget(options).open(signal)
          return {
            ...session,
            replaceFile(path, temporary, content, signal) {
              writeFileSync(archiveFile, '%PDF-1.4 Erfundener Brief Z, privat')
              return session.replaceFile(path, temporary, content, signal)
            },
          }
        },
      }))
    onTestFinished(() => {
      target.mockRestore()
    })

    expect((await scan()).lastRun).toMatchObject({
      status: 'success',
      damagedCopies: 1,
      repairedCopies: 0,
    })
    expect(nas.state.atomicReplacements).toBe(0)
    expect(nas.state.removedFiles).toEqual([
      expect.stringMatching(
        /^\/Sicherung\/postfuchs-sicherung\/objekte\/8f\/\.tmp-2026-11-23T02-00-00Z-2-[0-9a-f]{12}$/u,
      ),
    ])
    expect(
      readdirSync(
        nas.local('/Sicherung/postfuchs-sicherung/objekte/8f'),
      ).filter((name) => name.startsWith('.tmp-')),
    ).toEqual([])
    expect(readFileSync(nas.local(object), 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief X, privat',
    )
    expect(findings()).toEqual([found])
  }, 20_000)
})

describe('backup settings', () => {
  it('need a session', async () => {
    const context = await backupApp()
    for (const [method, url] of [
      ['GET', '/api/backup'],
      ['PUT', '/api/backup/settings'],
      ['POST', '/api/backup/run'],
      ['POST', '/api/backup/host-key/fetch'],
      ['GET', '/api/storage'],
    ] as const) {
      const response = await context.app.inject({ method, url })
      expect(response.statusCode, url).toBe(401)
      expect(response.json().code).toBe('sign-in-required')
    }
  })

  it('show the key of the NAS for confirmation, never return the password, and back up', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    mkdirSync(nas.local('/Sicherung'))

    const saved = await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas),
    )
    expect(saved.statusCode).toBe(200)
    expect(saved.body).not.toContain(nas.password)
    const enabled = await context.api.send('PATCH', '/api/backup/settings', {
      enabled: true,
    })
    expect(enabled.statusCode).toBe(200)
    expect(enabled.json()).toMatchObject({
      enabled: true,
      target: 'sftp',
      sftp: {
        host: '127.0.0.1',
        port: nas.port,
        username: 'sicherung',
        path: '/Sicherung',
        passwordSet: true,
        hostKey: null,
      },
    })
    // Without a confirmed key nothing is sent to the NAS.
    const incomplete = await runNow(context)
    expect(incomplete.statusCode).toBe(409)
    expect(incomplete.json().code).toBe('backup-incomplete')
    expect(nas.state.logins).toBe(0)

    const key = await context.api.send('POST', '/api/backup/host-key/fetch')
    expect(key.json()).toEqual({
      algorithm: 'ssh-ed25519',
      fingerprint: nas.fingerprint,
    })
    // Fetching the key does not log in.
    expect(nas.state.logins).toBe(0)
    const wrong = await context.api.send(
      'POST',
      '/api/backup/host-key/confirm',
      { fingerprint: `SHA256:${'A'.repeat(43)}` },
    )
    expect(wrong.statusCode).toBe(409)
    expect(wrong.json().code).toBe('host-key-changed')
    const confirmed = await context.api.send(
      'POST',
      '/api/backup/host-key/confirm',
      { fingerprint: nas.fingerprint },
    )
    expect(confirmed.json()).toMatchObject({
      sftp: {
        hostKey: { algorithm: 'ssh-ed25519', fingerprint: nas.fingerprint },
      },
    })

    const check = await context.api.send('POST', '/api/backup/check')
    expect(check.json()).toEqual({ ok: true, errorKind: null })
    // The check leaves nothing behind but the folder.
    expect(readdirSync(nas.local('/Sicherung/postfuchs-sicherung'))).toEqual([])

    expect((await runNow(context)).statusCode).toBe(202)
    const after = await status(context)
    expect(after.lastRun).toMatchObject({
      status: 'success',
      errorKind: null,
      trigger: 'hand',
      // The stand is named after the start in UTC, e.g. 2026-11-23T02-00-00Z.
      stand: `${local(23, 3).toISOString().slice(0, 19).replaceAll(':', '-')}Z`,
    })
    expect(after.lastSuccess).toEqual(after.lastRun)
    expect(standsOn(nas)).toEqual([after.lastRun!.stand])
    expect(after.notice).toBeNull()

    // The password appears nowhere: not in the log, not in the database.
    const everything = [
      ...context.logs,
      JSON.stringify(await status(context)),
      // Fresh rows sit in the WAL file until a checkpoint: read both.
      ...['postfuchs.sqlite', 'postfuchs.sqlite-wal']
        .map((name) => join(context.config.dataDir, name))
        .filter((path) => existsSync(path))
        .map((path) => readFileSync(path).toString('latin1')),
    ].join('\n')
    expect(everything).not.toContain(nas.password)
  })

  it('send an object again over SFTP only when its copy on the NAS has the wrong size', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    onTestFinished(() => nas.close())
    await setUp(context, nas)
    // An invented original, filed under the checksum of its content.
    const letter = Buffer.from('%PDF-1.4 Erfundener Brief der Gemeindekasse')
    const sha = createHash('sha256').update(letter).digest('hex')
    const folder = join(context.config.archiveDir, '2026', '11', sha)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'original.pdf'), letter)

    await runNow(context)
    // The letter and the database copy.
    expect((await status(context)).lastSuccess).toMatchObject({
      uploadedFiles: 2,
    })
    context.clock.now = local(24, 3)
    await runNow(context)
    // Only a new database copy.
    expect((await status(context)).lastSuccess).toMatchObject({
      uploadedFiles: 1,
    })

    const object = nas.local(
      `/Sicherung/postfuchs-sicherung/objekte/${sha.slice(0, 2)}/${sha}`,
    )
    writeFileSync(object, letter.subarray(0, 12))
    context.clock.now = local(25, 3)
    await runNow(context)
    expect((await status(context)).lastSuccess).toMatchObject({
      uploadedFiles: 2,
    })
    expect(readFileSync(object)).toEqual(letter)
  })

  it('keep the saved password when the field stays empty, and ask for the key again for another device', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    const kept = await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, password: '' },
      }),
    )
    expect(kept.json()).toMatchObject({
      sftp: { passwordSet: true, hostKey: { fingerprint: nas.fingerprint } },
    })
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).lastRun!.status).toBe('success')

    const moved = await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, host: 'localhost', password: '' },
      }),
    )
    // Another device: neither the key nor the saved password carry over.
    expect(moved.json()).toMatchObject({
      sftp: { hostKey: null, passwordSet: false },
    })
  })

  it('refuse paths that climb out of the folder', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    for (const path of ['/Sicherung/../etc', '../oben', 'a//b', '/a/./b']) {
      const response = await context.api.send(
        'PUT',
        '/api/backup/settings',
        sftpSettings(nas, { sftp: { ...sftpSettings(nas).sftp, path } }),
      )
      expect(response.statusCode, path).toBe(400)
      expect(response.json().code, path).toBe('backup-path-invalid')
    }
    const emptyPath = await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, { sftp: { ...sftpSettings(nas).sftp, path: '' } }),
    )
    expect(emptyPath.statusCode).toBe(400)
    expect(emptyPath.json()).toEqual({
      code: 'backup-path-required',
      message: 'Bitte gib den Ordner auf dem NAS an.',
    })
  })
})

it('keeps the previous week over SFTP and resumes pruning after a future stand is removed', async () => {
  const context = await backupApp()
  const nas = await fakeNas()
  await setUp(context, nas)
  const tiers = await context.api.send('PATCH', '/api/backup/settings', {
    keepDays: 1,
    keepWeeks: 2,
    keepMonths: 0,
    keepYears: 0,
  })
  expect(tiers.statusCode).toBe(200)

  for (const date of ['2026-11-28', '2026-11-29', '2026-11-30']) {
    context.clock.now = new Date(`${date}T02:00:00.000Z`)
    expect((await runNow(context)).statusCode, date).toBe(202)
    expect((await status(context)).lastRun?.status, date).toBe('success')
  }
  expect(standsOn(nas)).toEqual([
    '2026-11-29T02-00-00Z',
    '2026-11-30T02-00-00Z',
  ])

  const stands = nas.local('/Sicherung/postfuchs-sicherung/staende')
  const future = join(stands, '2036-01-01T00-00-00Z')
  cpSync(join(stands, '2026-11-30T02-00-00Z'), future, { recursive: true })
  context.clock.now = new Date('2026-12-01T02:00:00.000Z')
  expect((await runNow(context)).statusCode).toBe(202)
  const held = await status(context)
  expect(held.lastRun?.status).toBe('success')
  expect(held.notice).toEqual({
    kind: 'prune-held',
    lastSuccessAt: '2026-12-01T02:00:00.000Z',
  })
  expect(standsOn(nas)).toEqual([
    '2026-11-29T02-00-00Z',
    '2026-11-30T02-00-00Z',
    '2026-12-01T02-00-00Z',
    '2036-01-01T00-00-00Z',
  ])

  rmSync(future, { recursive: true })
  context.clock.now = new Date('2026-12-02T02:00:00.000Z')
  expect((await runNow(context)).statusCode).toBe(202)
  const resumed = await status(context)
  expect(resumed.lastRun?.status).toBe('success')
  expect(resumed.notice).toBeNull()
  expect(standsOn(nas)).toEqual([
    '2026-11-29T02-00-00Z',
    '2026-12-02T02-00-00Z',
  ])
})

describe('the NAS key', () => {
  it('stops the backup with a notice when the NAS shows another key, before sending the password', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    await runNow(context)
    const before = standsOn(nas)

    // Same address, another key (e.g. a reset NAS, or another device).
    await nas.close()
    const other = await fakeNas({ port: nas.port, root: nas.root })
    context.clock.now = local(24, 3)
    context.app.backupService.tick()
    await context.app.backupService.idle()

    const after = await status(context)
    expect(after.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'host-key-changed',
    })
    expect(after.notice).toMatchObject({ kind: 'host-key-changed' })
    expect(after.sftp!.changedHostKey).toMatchObject({
      algorithm: 'ssh-ed25519',
      fingerprint: other.fingerprint,
    })
    expect(other.state.logins).toBe(0)
    expect(standsOn(other)).toEqual(before)
    // No more attempts until someone looks at it.
    expect(after.nextAttemptAt).toBeNull()
    context.clock.now = local(24, 4)
    context.app.backupService.tick()
    await context.app.backupService.idle()
    expect((await status(context)).lastRun!.startedAt).toBe(
      after.lastRun!.startedAt,
    )

    // Confirming the new key resumes it.
    await context.api.send('POST', '/api/backup/host-key/fetch')
    await context.api.send('POST', '/api/backup/host-key/confirm', {
      fingerprint: other.fingerprint,
    })
    expect((await status(context)).notice).toBeNull()
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).lastRun!.status).toBe('success')
  })

  it('forgets the other key once the backup goes to a folder instead', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder },
    })
    const nas = await fakeNas()
    await setUp(context, nas)
    await nas.close()
    await fakeNas({ port: nas.port, root: nas.root })
    await runNow(context)
    expect((await status(context)).notice).toMatchObject({
      kind: 'host-key-changed',
    })
    await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect((await status(context)).notice).toBeNull()
  })

  it('keeps the last success while old runs are cleared away', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    await runNow(context)
    const success = (await status(context)).lastSuccess
    // Weeks of failed attempts, as when the NAS is off.
    const database = new Database(
      join(context.config.dataDir, 'postfuchs.sqlite'),
    )
    onTestFinished(() => {
      database.close()
    })
    const insert = database.prepare(
      "INSERT INTO backup_run (target, trigger, status, error_kind, started_at, finished_at) VALUES ('sftp', 'zeitplan', 'failed', 'unreachable', ?, ?)",
    )
    database.transaction(() => {
      for (let index = 0; index < 600; index++)
        insert.run('2026-11-23T04:00:00.000Z', '2026-11-23T04:00:01.000Z')
    })()
    await nas.close()
    await runNow(context)
    const after = await status(context)
    expect(after.lastRun).toMatchObject({ errorKind: 'unreachable' })
    expect(after.lastSuccess).toEqual(success)
    expect(
      database.prepare('SELECT count(*) AS n FROM backup_run').get(),
    ).toEqual({ n: 501 })
  })

  it('fails a file the NAS cannot store when closing it, and publishes no stand', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    nas.state.failClose = true
    await runNow(context)
    expect((await status(context)).lastRun).toMatchObject({ status: 'failed' })
    expect(standsOn(nas).filter((name) => !name.startsWith('.'))).toEqual([])
  })

  it('gives up on a NAS that stops answering', async () => {
    const context = await backupApp({ sftpOperationMs: 300 })
    const nas = await fakeNas()
    await setUp(context, nas)
    nas.state.stallWrites = true
    await runNow(context)
    expect((await status(context)).lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'timeout',
    })
  })

  it('counts a success only for the target it went to', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    await runNow(context)
    expect((await status(context)).lastSuccess).not.toBeNull()
    // The same day, another folder on the NAS: nothing is there yet.
    context.clock.now = local(23, 10)
    mkdirSync(nas.local('/Andere-Sicherung'))
    await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, path: '/Andere-Sicherung' },
      }),
    )
    const moved = await status(context)
    expect(moved.lastSuccess).toBeNull()
    expect(moved.nextAttemptAt).toBe(local(23, 10).toISOString())
  })

  it('tries a corrected password at once, also within 15 minutes', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, password: 'Falsches-Passwort-1' },
      }),
    )
    await runNow(context)
    context.clock.now = local(23, 3, 5)
    await context.api.send('PUT', '/api/backup/settings', sftpSettings(nas))
    expect((await status(context)).nextAttemptAt).toBe(
      local(23, 3, 5).toISOString(),
    )
  })

  it('reports a wrong password', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    await setUp(context, nas)
    await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, password: 'Falsches-Passwort-1' },
      }),
    )
    await runNow(context)
    const failed = await status(context)
    expect(failed.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'login-failed',
    })
    // A wrong password is not tried every 15 minutes (the NAS could lock
    // the account): next at the scheduled hour of the next day.
    expect(failed.nextAttemptAt).toBe(local(24, 3).toISOString())
    const logins = nas.state.logins
    context.clock.now = local(23, 3, 20)
    context.app.backupService.tick()
    await context.app.backupService.idle()
    expect((await status(context)).lastRun!.startedAt).toBe(
      failed.lastRun!.startedAt,
    )
    // Saving only the hour does not try the wrong password again before
    // the next scheduled time (now 04:00 the same day).
    context.clock.now = local(23, 3, 21)
    await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, password: '' },
      }),
    )
    expect(
      (
        await context.api.send('PATCH', '/api/backup/settings', {
          scheduleHour: 4,
        })
      ).statusCode,
    ).toBe(200)
    expect((await status(context)).nextAttemptAt).toBe(
      local(23, 4).toISOString(),
    )
    // A corrected password is tried at once.
    context.clock.now = local(23, 3, 21)
    await context.api.send('PUT', '/api/backup/settings', sftpSettings(nas))
    expect((await status(context)).nextAttemptAt).toBe(
      local(23, 3, 21).toISOString(),
    )
    context.app.backupService.tick()
    await context.app.backupService.idle()
    expect((await status(context)).lastRun!.status).toBe('success')
    expect(nas.state.logins).toBe(logins + 1)
  })

  it('backs up only to the home network', async () => {
    const context = await backupApp()
    const nas = await fakeNas()
    const response = await context.api.send(
      'PUT',
      '/api/backup/settings',
      sftpSettings(nas, {
        sftp: { ...sftpSettings(nas).sftp, host: '192.0.2.10' },
      }),
    )
    expect(response.statusCode).toBe(409)
    expect(response.json<{ message: string }>().message).toContain('Heimnetz')
    expect(response.json().code).toBe('backup-outside-home-network')
    expect(response.json().params).toEqual({ exampleAddress: '192.168.x.y' })
  })
})

it('rejects enabling an incomplete or public saved NAS', async () => {
  const context = await backupApp({ listen: false })
  const { api, config } = context
  const db = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    db.close()
  })
  db.exec(`INSERT INTO backup_settings (id, enabled, updated_at)
    VALUES (1, 0, '2026-11-23T02:00:00.000Z')`)

  const path = '/api/backup/settings'
  for (const target of ['sftp', 'smb', 'webdav', 'ftp']) {
    db.prepare('UPDATE backup_settings SET target = ? WHERE id = 1').run(target)
    const enabled = await api.send('PATCH', path, { enabled: true })
    expect(enabled.statusCode, target).toBe(409)
    expect(enabled.json()).toEqual({
      code: 'backup-nas-required',
      message: 'Bitte gib die Angaben zum NAS an.',
    })
  }

  db.exec(`UPDATE backup_settings SET target = 'sftp', sftp_host = '192.0.2.10',
    sftp_port = 22, sftp_username = 'testkonto', sftp_path = '/Sicherung' WHERE id = 1`)
  const enabled = await api.send('PATCH', path, { enabled: true })
  expect(enabled.statusCode).toBe(409)
  expect(enabled.json()).toEqual({
    code: 'backup-outside-home-network',
    params: { exampleAddress: '192.168.x.y' },
    message:
      'PostFuchs sichert nur auf ein Gerät im Heimnetz (etwa 192.168.x.y). Diese Adresse liegt außerhalb.',
  })
  expect(await status(context)).toMatchObject({ enabled: false })
})

describe('the schedule', () => {
  it('reschedules a daily backup on PATCH', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const { api, config, clock } = await backupApp({
      environment: { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder },
      listen: false,
      start: local(23, 2),
    })
    const settings = {
      target: 'ordner',
      sftp: null,
      smb: null,
    }
    const path = '/api/backup/settings'
    expect((await api.send('PUT', path, settings)).statusCode).toBe(200)
    const db = new Database(join(config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    db.exec(`INSERT INTO backup_run (target, trigger, status, error_kind, started_at, finished_at)
      VALUES ('ordner', 'zeitplan', 'failed', 'login-failed',
              '2026-11-23T02:00:00.000Z', '2026-11-23T02:00:01.000Z')`)

    clock.now = local(23, 3, 21)
    const enabled = await api.send('PATCH', path, { enabled: true })
    expect(enabled.statusCode).toBe(200)
    expect(enabled.json()).toMatchObject({
      enabled: true,
      nextAttemptAt: '2026-11-24T02:00:00.000Z',
    })
    const rescheduled = await api.send('PATCH', path, { scheduleHour: 4 })
    expect(rescheduled.statusCode).toBe(200)
    expect(rescheduled.json()).toMatchObject({
      enabled: true,
      scheduleHour: 4,
      nextAttemptAt: '2026-11-23T03:00:00.000Z',
    })
  })

  it('backs up once a day at the set hour', async () => {
    const context = await backupApp({ start: local(23, 3) })
    const nas = await fakeNas()
    await setUp(context, nas)
    const tick = async (at: Date) => {
      context.clock.now = at
      context.app.backupService.tick()
      await context.app.backupService.idle()
      return standsOn(nas).length
    }
    // Set up at 03:00: the first backup is due at once.
    expect(await tick(local(23, 3))).toBe(1)
    expect(await tick(local(23, 10))).toBe(1)
    expect(await tick(local(24, 2, 59))).toBe(1)
    expect((await status(context)).nextAttemptAt).toBe(
      local(24, 3).toISOString(),
    )
    expect(await tick(local(24, 3))).toBe(2)
  })

  // Each backup takes some seconds on a slow CI runner.
  const twoBackups = 60_000

  /** An app started at `start` with the process in New York (#84). */
  async function scheduledInNewYork(start: string) {
    const processZone = process.env.TZ
    process.env.TZ = 'America/New_York'
    onTestFinished(() => {
      if (processZone === undefined) delete process.env.TZ
      else process.env.TZ = processZone
    })
    const context = await backupApp({ start: new Date(start) })
    const nas = await fakeNas()
    await setUp(context, nas)
    const tick = async (at: string) => {
      context.clock.now = new Date(at)
      context.app.backupService.tick()
      await context.app.backupService.idle()
      return standsOn(nas).length
    }
    return { context, tick }
  }

  it(
    'keeps the set hour in Berlin when the clocks go forward, whatever the process time zone',
    async () => {
      // 03:00 in Berlin on 2026-03-28 (CET, UTC+1).
      const { context, tick } = await scheduledInNewYork(
        '2026-03-28T02:00:00.000Z',
      )
      expect(await tick('2026-03-28T02:00:00.000Z')).toBe(1)
      // The clocks go forward that night: 03:00 is 01:00 UTC (CEST).
      expect((await status(context)).nextAttemptAt).toBe(
        '2026-03-29T01:00:00.000Z',
      )
      expect(await tick('2026-03-29T00:59:00.000Z')).toBe(1)
      expect(await tick('2026-03-29T01:00:00.000Z')).toBe(2)
      expect((await status(context)).nextAttemptAt).toBe(
        '2026-03-30T01:00:00.000Z',
      )
    },
    twoBackups,
  )

  it(
    'keeps the set hour in Berlin when the clocks go back, whatever the process time zone',
    async () => {
      // 03:00 in Berlin on 2026-10-24 (CEST, UTC+2).
      const { context, tick } = await scheduledInNewYork(
        '2026-10-24T01:00:00.000Z',
      )
      expect(await tick('2026-10-24T01:00:00.000Z')).toBe(1)
      // Back to CET that night: 03:00 is 02:00 UTC.
      expect((await status(context)).nextAttemptAt).toBe(
        '2026-10-25T02:00:00.000Z',
      )
      expect(await tick('2026-10-25T01:59:00.000Z')).toBe(1)
      expect(await tick('2026-10-25T02:00:00.000Z')).toBe(2)
    },
    twoBackups,
  )

  it('counts a retry that finishes after the set hour for that day', async () => {
    const context = await backupApp({ start: local(23, 2, 50) })
    const nas = await fakeNas()
    await setUp(context, nas)
    // Begun at 02:50 (before the hour), done at 03:20.
    context.clock.now = local(23, 2, 50)
    await context.api.send('POST', '/api/backup/run')
    context.clock.now = local(23, 3, 20)
    await context.app.backupService.idle()
    expect(standsOn(nas)).toHaveLength(1)
    context.clock.now = local(23, 3, 21)
    context.app.backupService.tick()
    await context.app.backupService.idle()
    expect(standsOn(nas)).toHaveLength(1)
    expect((await status(context)).nextAttemptAt).toBe(
      local(24, 3).toISOString(),
    )
  })

  it('waits for a sleeping NAS, tries again after 15 minutes and warns only after the set days', async () => {
    const context = await backupApp({ start: local(20, 3) })
    const nas = await fakeNas()
    await setUp(context, nas)
    await runNow(context)
    expect((await status(context)).lastSuccess?.finishedAt).toBe(
      '2026-11-20T02:00:00.000Z',
    )
    await nas.close()

    context.clock.now = local(21, 3)
    context.app.backupService.tick()
    await context.app.backupService.idle()
    let current = await status(context)
    expect(current.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'unreachable',
    })
    expect(current.nextAttemptAt).toBe(local(21, 3, 15).toISOString())
    expect(current.notice).toBeNull()
    const failedAt = current.lastRun!.startedAt

    context.clock.now = local(21, 3, 10)
    context.app.backupService.tick()
    await context.app.backupService.idle()
    expect((await status(context)).lastRun!.startedAt).toBe(failedAt)

    // Three days after the last success (20th, 03:00) and a minute.
    context.clock.now = local(23, 3, 1)
    current = await status(context)
    expect(current.notice).toEqual({
      kind: 'too-old',
      lastSuccessAt: '2026-11-20T02:00:00.000Z',
    })
    context.clock.now = local(23, 2, 59)
    expect((await status(context)).notice).toBeNull()
  })

  it('warns when a backup never succeeded within the set days', async () => {
    const context = await backupApp({ start: local(20, 12) })
    const nas = await fakeNas()
    await setUp(context, nas)
    await nas.close()
    context.clock.now = local(23, 12, 1)
    expect((await status(context)).notice).toEqual({
      kind: 'never',
      lastSuccessAt: null,
    })
  })

  it('says so when the saved password can no longer be read', async () => {
    const environment = tempEnvironment()
    const first = await backupApp({ environment })
    const nas = await fakeNas()
    await setUp(first, nas)
    await first.app.close()
    rmSync(join(first.config.dataDir, 'backup-key-secret'))

    const second = await backupApp({ environment })
    expect((await status(second)).notice).toMatchObject({
      kind: 'password-unreadable',
    })
    await runNow(second)
    expect(nas.state.logins).toBe(0)
  })
})

describe('a folder on the server', () => {
  /** Chooses the folder (PUT), then switches on with `preferences` (PATCH). */
  async function useFolder(
    context: Context,
    preferences: Record<string, unknown> = {},
  ) {
    const way = await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(way.statusCode).toBe(200)
    const saved = await context.api.send('PATCH', '/api/backup/settings', {
      enabled: true,
      ...preferences,
    })
    expect(saved.statusCode).toBe(200)
  }

  it('keeps the saved retention tiers when an update omits them', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder },
      listen: false,
    })
    await useFolder(context)
    const save = (tiers: Partial<BackupRetention> = {}) =>
      context.api.send('PATCH', '/api/backup/settings', {
        keepDays: 7,
        ...tiers,
      })
    expect(await status(context)).toMatchObject({
      keepDays: 7,
      keepWeeks: 4,
      keepMonths: 12,
      keepYears: 3,
    })
    expect((await save()).statusCode).toBe(200)
    expect(await status(context)).toMatchObject({
      keepWeeks: 4,
      keepMonths: 12,
      keepYears: 3,
    })
    expect(
      (await save({ keepWeeks: 52, keepMonths: 60, keepYears: 20 })).statusCode,
    ).toBe(200)
    expect(await status(context)).toMatchObject({
      keepWeeks: 52,
      keepMonths: 60,
      keepYears: 20,
    })
    expect((await save({ keepWeeks: 0 })).statusCode).toBe(200)
    for (const invalid of [
      { keepWeeks: -1 },
      { keepWeeks: 53 },
      { keepWeeks: 1.5 },
      { keepMonths: -1 },
      { keepMonths: 61 },
      { keepYears: -1 },
      { keepYears: 21 },
    ]) {
      expect((await save(invalid)).statusCode, JSON.stringify(invalid)).toBe(
        400,
      )
    }
    expect(await status(context)).toMatchObject({
      keepWeeks: 0,
      keepMonths: 60,
      keepYears: 20,
    })
  })

  it('shows a cleanup hold until a successful run can clean up again', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: {
        ...tempEnvironment(),
        POSTFUCHS_BACKUP_DIR: folder,
        LOG_LEVEL: 'warn',
      },
      start: new Date('2026-11-22T03:00:00.000Z'),
      listen: false,
    })
    await useFolder(context, {
      keepDays: 1,
      keepWeeks: 0,
      keepMonths: 0,
      keepYears: 0,
    })
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).notice).toBeNull()
    const stands = join(folder, 'postfuchs-sicherung/staende')
    const future = join(stands, '2036-01-01T00-00-00Z')
    cpSync(join(stands, '2026-11-22T03-00-00Z'), future, { recursive: true })

    context.clock.now = new Date('2026-11-23T03:00:00.000Z')
    expect((await runNow(context)).statusCode).toBe(202)
    const held = await status(context)
    expect(held.lastSuccess).toMatchObject({
      status: 'success',
      stand: '2026-11-23T03-00-00Z',
    })
    expect(held.notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-23T03:00:00.000Z',
    })
    expect(
      context.logs.filter((line) => line.includes('BACKUP_PRUNE_HELD')),
    ).toHaveLength(1)
    // A hold stored before its reason was (#264) still means the clock.
    const legacy = new Database(
      join(context.config.dataDir, 'postfuchs.sqlite'),
    )
    try {
      expect(
        legacy
          .prepare(
            "UPDATE backup_run SET prune_held_reason = NULL WHERE stand = '2026-11-23T03-00-00Z' AND prune_held = 1",
          )
          .run().changes,
      ).toBe(1)
    } finally {
      legacy.close()
    }
    expect((await status(context)).notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-23T03:00:00.000Z',
    })

    context.clock.now = new Date('2026-11-27T03:00:00.000Z')
    expect((await status(context)).notice).toEqual({
      kind: 'too-old',
      lastSuccessAt: '2026-11-23T03:00:00.000Z',
    })
    rmSync(future, { recursive: true })
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).notice).toBeNull()
    expect(readdirSync(stands)).toEqual(['2026-11-27T03-00-00Z'])

    const db = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    expect(
      db.prepare('SELECT stand, prune_held FROM backup_run ORDER BY id').all(),
    ).toEqual([
      { stand: '2026-11-22T03-00-00Z', prune_held: 0 },
      { stand: '2026-11-23T03-00-00Z', prune_held: 1 },
      { stand: '2026-11-27T03-00-00Z', prune_held: 0 },
    ])
  })

  it('keeps a cleanup hold when cleanup fails before checking the stands', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: {
        ...tempEnvironment(),
        POSTFUCHS_BACKUP_DIR: folder,
        LOG_LEVEL: 'warn',
      },
      listen: false,
    })
    await useFolder(context, {
      keepDays: 1,
      keepWeeks: 0,
      keepMonths: 0,
      keepYears: 0,
    })
    const stands = 'postfuchs-sicherung/staende'
    const future = join(folder, stands, '2036-01-01T00-00-00Z')
    mkdirSync(future, { recursive: true })

    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-23T02:00:00.000Z',
    })

    const originalTarget = folderBackup.folderTarget
    const nextStand = '2026-11-24T02-00-00Z'
    const target = vi
      .spyOn(folderBackup, 'folderTarget')
      .mockImplementation((options) => ({
        async open(signal) {
          const session = await originalTarget(options).open(signal)
          let published = false
          let standListings = 0
          return {
            ...session,
            async rename(from, to) {
              await session.rename(from, to)
              if (to === `${stands}/${nextStand}`) published = true
            },
            async list(path) {
              const entries = await session.list(path)
              if (published && path === stands && ++standListings === 2)
                return (
                  entries && [
                    ...entries,
                    { name: '2026-11-24T01-00-00Z', kind: 'folder' },
                  ]
                )
              return entries
            },
          }
        },
      }))
    onTestFinished(() => {
      target.mockRestore()
    })

    context.clock.now = local(24, 3)
    expect((await runNow(context)).statusCode).toBe(202)
    target.mockRestore()
    const afterFailure = await status(context)
    expect(afterFailure.lastRun?.status).toBe('success')
    expect(afterFailure.notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-24T02:00:00.000Z',
    })
    expect(
      context.logs.filter((line) => line.includes('BACKUP_PRUNE_FAILED')),
    ).toHaveLength(1)
    expect(
      context.logs.filter((line) => line.includes('BACKUP_PRUNE_HELD')),
    ).toHaveLength(1)

    rmSync(future, { recursive: true })
    context.clock.now = local(25, 3)
    expect((await runNow(context)).statusCode).toBe(202)
    const resumed = await status(context)
    expect(resumed.lastRun?.status).toBe('success')
    expect(resumed.notice).toBeNull()
    expect(readdirSync(join(folder, stands))).toEqual(['2026-11-25T02-00-00Z'])

    const db = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    expect(
      db.prepare('SELECT stand, prune_held FROM backup_run ORDER BY id').all(),
    ).toEqual([
      { stand: '2026-11-23T02-00-00Z', prune_held: 1 },
      { stand: '2026-11-24T02-00-00Z', prune_held: 1 },
      { stand: '2026-11-25T02-00-00Z', prune_held: 0 },
    ])
  })

  async function setUpFolderCleanup() {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: {
        ...tempEnvironment(),
        POSTFUCHS_BACKUP_DIR: folder,
        LOG_LEVEL: 'warn',
      },
      listen: false,
    })
    await useFolder(context, {
      keepDays: 1,
      keepWeeks: 0,
      keepMonths: 0,
      keepYears: 0,
    })
    return { context, folder }
  }

  async function setUpListingHold({
    hiddenStand = '2026-11-23T02-00-00Z',
    beforeChecksum,
  }: {
    hiddenStand?: string
    beforeChecksum?: (path: string) => Promise<void>
  } = {}) {
    const { context, folder } = await setUpFolderCleanup()
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).lastRun?.status).toBe('success')

    const stands = 'postfuchs-sicherung/staende'
    const originalTarget = folderBackup.folderTarget
    const target = vi
      .spyOn(folderBackup, 'folderTarget')
      .mockImplementation((options) => ({
        async open(signal) {
          const session = await originalTarget(options).open(signal)
          let published = false
          return {
            ...session,
            async rename(from, to) {
              await session.rename(from, to)
              if (to === `${stands}/2026-11-24T02-00-00Z`) published = true
            },
            async list(path) {
              const entries = await session.list(path)
              return published && path === stands
                ? entries?.filter(({ name }) => name !== hiddenStand)
                : entries
            },
            async checksum(path, size, signal) {
              if (published) await beforeChecksum?.(path)
              return session.checksum(path, size, signal)
            },
          }
        },
      }))
    onTestFinished(() => {
      target.mockRestore()
    })
    const db = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    context.clock.now = local(24, 3)
    return { context, db, folder, target }
  }

  function refuseUnusedObjectRemoval(folder: string) {
    const prefix = 'postfuchs-sicherung/objekte/8f'
    const object = `${prefix}/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32`
    const objectFile = join(folder, object)
    mkdirSync(join(folder, prefix), { recursive: true })
    writeFileSync(objectFile, '%PDF-1.4 Erfundener Brief B, privat')

    const refuseRemoval = vi.fn(() => {
      throw new Error('Deleting the object is not allowed')
    })
    const originalTarget = folderBackup.folderTarget
    const target = vi
      .spyOn(folderBackup, 'folderTarget')
      .mockImplementation((options) => ({
        async open(signal) {
          const session = await originalTarget(options).open(signal)
          return {
            ...session,
            async removeFile(path) {
              if (path === object) refuseRemoval()
              await session.removeFile(path)
            },
          }
        },
      }))
    onTestFinished(() => {
      target.mockRestore()
    })
    return { objectFile, refuseRemoval }
  }

  it('shows a listing hold until a run sees all its stands again', async () => {
    const { context, db, target } = await setUpListingHold()
    const latestHold = db.prepare(
      'SELECT prune_held, prune_held_reason FROM backup_run ORDER BY id DESC LIMIT 1',
    )

    expect((await runNow(context)).statusCode).toBe(202)
    const held = await status(context)
    expect(held.lastRun?.status).toBe('success')
    expect(held.notice).toEqual({
      kind: 'prune-held-listing',
      lastSuccessAt: '2026-11-24T02:00:00.000Z',
    })
    expect(latestHold.get()).toEqual({
      prune_held: 1,
      prune_held_reason: 'listing',
    })
    expect(
      context.logs.filter((line) => line.includes('BACKUP_PRUNE_HELD')),
    ).toHaveLength(1)

    target.mockRestore()
    context.clock.now = local(25, 3)
    expect((await runNow(context)).statusCode).toBe(202)
    const resumed = await status(context)
    expect(resumed.lastRun?.status).toBe('success')
    expect(resumed.notice).toBeNull()
    expect(latestHold.get()).toEqual({
      prune_held: 0,
      prune_held_reason: null,
    })
  })

  it('shows its own hold when the new stand is missing from the clean-up list', async () => {
    const { context, db, target } = await setUpListingHold({
      hiddenStand: '2026-11-24T02-00-00Z',
    })

    expect((await runNow(context)).statusCode).toBe(202)
    const held = await status(context)
    expect(held.lastRun?.status).toBe('success')
    expect(held.notice).toEqual({
      kind: 'prune-held-own',
      lastSuccessAt: '2026-11-24T02:00:00.000Z',
    })
    expect(
      db
        .prepare(
          'SELECT prune_held, prune_held_reason FROM backup_run ORDER BY id DESC LIMIT 1',
        )
        .get(),
    ).toEqual({ prune_held: 1, prune_held_reason: 'own' })
    expect(
      context.logs.filter((line) => line.includes('BACKUP_PRUNE_HELD')),
    ).toHaveLength(1)

    target.mockRestore()
    context.clock.now = local(25, 3)
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).notice).toBeNull()
  })

  it('withdraws a listing hold once a clean-up finds every stand, even if removing then fails', async () => {
    const { context, db, folder, target } = await setUpListingHold()
    const latestHold = db.prepare(
      'SELECT prune_held, prune_held_reason FROM backup_run ORDER BY id DESC LIMIT 1',
    )
    expect((await runNow(context)).statusCode).toBe(202)
    expect(latestHold.get()).toEqual({
      prune_held: 1,
      prune_held_reason: 'listing',
    })

    target.mockRestore()
    const { objectFile, refuseRemoval } = refuseUnusedObjectRemoval(folder)
    const logStart = context.logs.length
    context.clock.now = local(25, 3)
    expect((await runNow(context)).statusCode).toBe(202)

    const afterFailure = await status(context)
    expect(afterFailure.lastRun?.status).toBe('success')
    expect(afterFailure.notice).toBeNull()
    expect(latestHold.get()).toEqual({
      prune_held: 0,
      prune_held_reason: null,
    })
    expect(
      context.logs
        .slice(logStart)
        .filter((line) => line.includes('BACKUP_PRUNE_FAILED')),
    ).toHaveLength(1)
    expect(refuseRemoval).toHaveBeenCalledTimes(1)
    expect(existsSync(objectFile)).toBe(true)
  })

  it('keeps a clock hold when a later clean-up fails after checking the stands', async () => {
    const { context, folder } = await setUpFolderCleanup()
    const future = join(
      folder,
      'postfuchs-sicherung/staende/2036-01-01T00-00-00Z',
    )
    mkdirSync(future, { recursive: true })
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-23T02:00:00.000Z',
    })

    rmSync(future, { recursive: true })
    const { objectFile, refuseRemoval } = refuseUnusedObjectRemoval(folder)
    const logStart = context.logs.length
    context.clock.now = local(24, 3)
    expect((await runNow(context)).statusCode).toBe(202)

    const afterFailure = await status(context)
    expect(afterFailure.lastRun?.status).toBe('success')
    expect(afterFailure.notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-11-24T02:00:00.000Z',
    })
    expect(
      context.logs
        .slice(logStart)
        .filter((line) => line.includes('BACKUP_PRUNE_FAILED')),
    ).toHaveLength(1)
    expect(refuseRemoval).toHaveBeenCalledTimes(1)
    expect(existsSync(objectFile)).toBe(true)
  })

  it('persists a listing hold before the run can be interrupted during read-back', async () => {
    let markReading!: () => void
    const reading = new Promise<void>((resolve) => {
      markReading = resolve
    })
    let resume!: () => void
    const paused = new Promise<void>((resolve) => {
      resume = resolve
    })
    const hash =
      '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
    const { context, db } = await setUpListingHold({
      async beforeChecksum(path) {
        if (path === `postfuchs-sicherung/objekte/8f/${hash}`) {
          markReading()
          await paused
        }
      },
    })
    const archive = join(context.config.archiveDir, '2026/11', hash)
    mkdirSync(archive, { recursive: true })
    writeFileSync(
      join(archive, 'original.pdf'),
      '%PDF-1.4 Erfundener Brief B, privat',
    )
    // The next read-back checks objects beginning with 8, including letter B.
    db.prepare("UPDATE backup_read_back SET prefix = '7'").run()

    try {
      expect(
        (await context.api.send('POST', '/api/backup/run')).statusCode,
      ).toBe(202)
      expect(
        await Promise.race([
          reading.then(() => 'reading'),
          context.app.backupService.idle().then(() => 'finished'),
        ]),
      ).toBe('reading')
      expect(
        db
          .prepare(
            'SELECT prune_held, prune_held_reason FROM backup_run ORDER BY id DESC LIMIT 1',
          )
          .get(),
      ).toEqual({ prune_held: 1, prune_held_reason: 'listing' })
      expect((await status(context)).notice).toEqual({
        kind: 'prune-held-listing',
        lastSuccessAt: '2026-11-24T02:00:00.000Z',
      })
    } finally {
      resume()
      await context.app.backupService.idle()
    }
  })

  it('serves status and starts a run with the read-back table missing', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: {
        ...tempEnvironment(),
        POSTFUCHS_BACKUP_DIR: folder,
        LOG_LEVEL: 'warn',
      },
      listen: false,
    })
    const saved = await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(saved.statusCode).toBe(200)
    expect(
      (
        await context.api.send('PATCH', '/api/backup/settings', {
          enabled: true,
        })
      ).statusCode,
    ).toBe(200)
    const db = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    db.exec('DROP TABLE backup_read_back')

    expect((await status(context)).damagedCopies).toBeNull()
    const run = await runNow(context)
    expect(run.statusCode).toBe(202)
    expect(backupStatusSchema.parse(run.json()).damagedCopies).toBeNull()
    expect(await status(context)).toMatchObject({
      lastRun: { status: 'success' },
      damagedCopies: null,
    })
    const warnings = context.logs
      .filter((line) => line.includes('BACKUP_READ_BACK_STATUS_FAILED'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(warnings).toEqual([
      expect.objectContaining({
        level: 40,
        code: 'BACKUP_READ_BACK_STATUS_FAILED',
      }),
    ])
    expect(warnings[0]).not.toHaveProperty('path')
    expect(warnings[0]).not.toHaveProperty('err')
  })

  it('is offered only with POSTFUCHS_BACKUP_DIR', async () => {
    const context = await backupApp()
    const response = await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(response.statusCode).toBe(409)
    expect(response.json().code).toBe('backup-folder-missing')
    expect(response.json().params).toEqual({
      settingName: 'POSTFUCHS_BACKUP_DIR',
    })
    expect((await status(context)).folderAvailable).toBe(false)
  })

  it('rejects enabling without a backup way', async () => {
    const context = await backupApp({ listen: false })
    const enabled = await context.api.send('PATCH', '/api/backup/settings', {
      enabled: true,
    })
    expect(enabled.statusCode).toBe(409)
    expect(enabled.json()).toEqual({
      code: 'backup-target-required',
      message: 'Richte zuerst einen Sicherungsweg ein.',
    })
    expect(await status(context)).toMatchObject({
      target: null,
      enabled: false,
    })
  })

  it('rejects enabling a saved folder without POSTFUCHS_BACKUP_DIR', async () => {
    const context = await backupApp({ listen: false })
    const { api, config } = context
    const db = new Database(join(config.dataDir, 'postfuchs.sqlite'))
    onTestFinished(() => {
      db.close()
    })
    db.exec(`INSERT INTO backup_settings (id, target, enabled, updated_at)
      VALUES (1, 'ordner', 0, '2026-11-23T02:00:00.000Z')`)

    const path = '/api/backup/settings'
    const selected = await api.send('PUT', path, {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    const enabled = await api.send('PATCH', path, { enabled: true })
    for (const response of [selected, enabled]) {
      expect(response.statusCode).toBe(409)
      expect(response.json()).toEqual({
        code: 'backup-folder-missing',
        params: { settingName: 'POSTFUCHS_BACKUP_DIR' },
        message:
          'Für „Ordner auf dem Server“ ist kein Sicherungsordner eingerichtet (POSTFUCHS_BACKUP_DIR).',
      })
    }
    expect(await status(context)).toMatchObject({
      target: 'ordner',
      enabled: false,
    })
  })

  it('backs up into it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder },
    })
    const response = await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(response.json()).toMatchObject({
      folderAvailable: true,
      target: 'ordner',
    })
    expect(
      (
        await context.api.send('PATCH', '/api/backup/settings', {
          enabled: true,
        })
      ).statusCode,
    ).toBe(200)
    expect((await runNow(context)).statusCode).toBe(202)
    expect((await status(context)).lastRun!.status).toBe('success')
    expect(readdirSync(join(folder, 'postfuchs-sicherung')).sort()).toEqual([
      'LIESMICH.txt',
      'objekte',
      'staende',
    ])
  })
})

describe('a share that is not mounted', () => {
  it('does not keep PostFuchs from starting; the backup says what is wrong', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const context = await backupApp({
      environment: {
        ...tempEnvironment(),
        POSTFUCHS_BACKUP_DIR: join(folder, 'nicht-eingehaengt'),
      },
    })
    await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(
      (
        await context.api.send('PATCH', '/api/backup/settings', {
          enabled: true,
        })
      ).statusCode,
    ).toBe(200)
    await runNow(context)
    expect((await status(context)).lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'target-missing',
    })
  })
})

describe('restoring', () => {
  it('keeps the reminder across sign-in, a failed save and restart until daily backups are set up', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const before = await backupApp({
      environment: { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder },
      listen: false,
    })
    expect((await status(before)).restorePending).toBeUndefined()
    const destination = { target: 'ordner', sftp: null, smb: null }
    const path = '/api/backup/settings'
    expect((await before.api.send('PUT', path, destination)).statusCode).toBe(
      200,
    )
    expect(
      (await before.api.send('PATCH', path, { enabled: true })).statusCode,
    ).toBe(200)
    expect(
      (await before.api.send('PATCH', path, { enabled: false })).statusCode,
    ).toBe(200)
    expect((await status(before)).restorePending).toBeUndefined()
    expect((await runNow(before)).statusCode).toBe(202)
    await before.app.close()

    const environment = tempEnvironment()
    await restoreBackup({
      source: folder,
      archiveDir: environment.POSTFUCHS_ARCHIVE_DIR,
      dataDir: environment.POSTFUCHS_DATA_DIR,
    })
    const restored = await backupApp({ environment, listen: false })
    expect((await restored.api.session()).account?.username).toBe('anna')
    expect(await status(restored)).toMatchObject({
      enabled: false,
      nextAttemptAt: null,
      restorePending: true,
    })
    // The restored server has no mounted folder configured yet.
    const rejected = await restored.api.send('PATCH', path, { enabled: true })
    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().code).toBe('backup-folder-missing')
    expect((await status(restored)).restorePending).toBe(true)
    await restored.app.close()

    const restarted = await backupApp({
      environment: { ...environment, POSTFUCHS_BACKUP_DIR: folder },
      listen: false,
    })
    expect((await status(restarted)).restorePending).toBe(true)
    const saved = await restarted.api.send('PUT', path, destination)
    expect(saved.json()).toMatchObject({
      enabled: false,
      restorePending: true,
    })
    const enabled = await restarted.api.send('PATCH', path, { enabled: true })
    expect(enabled.json()).toMatchObject({ enabled: true, notice: null })
    expect(enabled.json().restorePending).toBeUndefined()
    const paused = await restarted.api.send('PATCH', path, { enabled: false })
    expect(paused.json()).toMatchObject({ enabled: false, notice: null })
    await restarted.app.close()
    const again = await backupApp({ environment, listen: false })
    expect((await status(again)).restorePending).toBeUndefined()
    expect(await status(again)).toMatchObject({ enabled: false, notice: null })
  })

  it('returns both a changed server key and the pending setup after a restart', async () => {
    const environment = tempEnvironment()
    const context = await backupApp({ environment, listen: false })
    await context.app.close()
    const sqlite = new Database(
      join(environment.POSTFUCHS_DATA_DIR, 'postfuchs.sqlite'),
    )
    try {
      sqlite.exec(`INSERT INTO backup_settings
        (id, updated_at, restore_pending, target, changed_host_key_fingerprint)
        VALUES (1, '2026-11-23T03:00:00Z', 1, 'sftp', 'synthetic-fingerprint')`)
    } finally {
      sqlite.close()
    }
    const restarted = await backupApp({ environment, listen: false })
    expect(await status(restarted)).toMatchObject({
      enabled: false,
      restorePending: true,
      notice: { kind: 'host-key-changed' },
    })
  })

  it('keeps the reminder if the switch is on before the NAS access is ready', async () => {
    const context = await backupApp({ listen: false })
    // A restored WebDAV destination has neither a password nor consent.
    const sqlite = new Database(
      join(context.config.dataDir, 'postfuchs.sqlite'),
    )
    try {
      sqlite.exec(`INSERT INTO backup_settings
        (id, updated_at, restore_pending, target, webdav_host, webdav_port,
         webdav_username, webdav_path, webdav_encryption)
        VALUES (1, '2026-11-23T03:00:00Z', 1, 'webdav', '127.0.0.1', 80,
          'testkonto', '/Sicherung', 'none')`)
    } finally {
      sqlite.close()
    }
    const path = '/api/backup/settings'
    const enabled = await context.api.send('PATCH', path, { enabled: true })
    expect(enabled.json()).toMatchObject({
      enabled: true,
      restorePending: true,
      webdav: { passwordSet: false, allowUnencrypted: false },
    })
    const settings = {
      target: 'webdav',
      sftp: null,
      smb: null,
      webdav: {
        host: '127.0.0.1',
        port: 80,
        username: 'testkonto',
        path: '/Sicherung',
        encryption: 'none',
        password: 'Erfundenes-Testpasswort',
        allowUnencrypted: false,
      },
    }
    const saved = await context.api.send('PUT', path, settings)
    expect(saved.json()).toMatchObject({
      restorePending: true,
      webdav: { passwordSet: true, allowUnencrypted: false },
    })
    const secure = await context.api.send('PUT', path, {
      ...settings,
      webdav: { ...settings.webdav, port: 443, encryption: 'tls' },
    })
    expect(secure.json().restorePending).toBeUndefined()
    expect(secure.json()).toMatchObject({
      enabled: true,
      notice: null,
      webdav: { passwordSet: true, allowUnencrypted: false },
    })
  })

  it('needs PostFuchs stopped and an empty data folder, unless told to overwrite', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'postfuchs-nas-ordner-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const environment = { ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: folder }
    // With the analysis running, PostFuchs holds the archive lock.
    const context = await backupApp({
      environment,
      analysis: true,
      listen: false,
    })
    await context.api.send('PUT', '/api/backup/settings', {
      target: 'ordner',
      sftp: null,
      smb: null,
    })
    expect(
      (
        await context.api.send('PATCH', '/api/backup/settings', {
          enabled: true,
        })
      ).statusCode,
    ).toBe(200)
    // A saved NAS password in the backed-up database (from an earlier SFTP
    // setup): the restore must not bring it back.
    const live = new Database(join(context.config.dataDir, 'postfuchs.sqlite'))
    live
      .prepare(
        `UPDATE backup_settings SET sftp_password_encrypted = 'v1:erfunden',
           webdav_password_encrypted = 'v1:erfunden', webdav_allow_unencrypted = 1,
           ftp_password_encrypted = 'v1:erfunden', ftp_allow_unencrypted = 1`,
      )
      .run()
    live.close()
    await runNow(context)
    const target = {
      source: folder,
      archiveDir: context.config.archiveDir,
      dataDir: context.config.dataDir,
      overwrite: true,
    }
    await expect(restoreBackup(target)).rejects.toThrow('PostFuchs läuft noch')
    // Also with another archive (#157): the data folder is locked as well,
    // so the database the server has open is neither moved nor replaced.
    const otherArchive = mkdtempSync(
      join(tmpdir(), 'postfuchs-anderes-archiv-'),
    )
    onTestFinished(() => rmSync(otherArchive, { recursive: true, force: true }))
    await expect(
      restoreBackup({ ...target, archiveDir: otherArchive }),
    ).rejects.toThrow('PostFuchs läuft noch')
    expect(
      readdirSync(context.config.dataDir).filter(
        (name) =>
          name.includes('vor-wiederherstellung') ||
          name === 'wiederherstellung-laeuft',
      ),
    ).toEqual([])
    // Nothing of the stand reached the other archive either.
    expect(
      readdirSync(otherArchive).filter(
        (name) => !name.startsWith('.postfuchs-lock.sqlite'),
      ),
    ).toEqual([])
    await context.app.close()

    await expect(
      restoreBackup({ ...target, overwrite: false }),
    ).rejects.toThrow('Im Datenordner liegt schon eine Datenbank')
    // Changed after the backup, so the restore must visibly replace it.
    const before = new Database(
      join(context.config.dataDir, 'postfuchs.sqlite'),
    )
    before
      .prepare(
        "INSERT INTO user_account (username, display_name, password_hash) VALUES ('bert', 'Bert', 'erfunden')",
      )
      .run()
    expect(before.prepare('SELECT count(*) AS n FROM session').get()).toEqual({
      n: 1,
    })
    before.close()
    // The scanner keys of this installation (the receiver is off here).
    for (const name of ['sftp-host-ed25519', 'sftp-host-rsa'])
      writeFileSync(
        join(context.config.dataDir, name),
        'erfundener Schlüssel',
        {
          mode: 0o600,
        },
      )
    expect(existsSync(join(context.config.dataDir, 'ai-key-secret'))).toBe(true)
    await restoreBackup(target)
    const restored = new Database(
      join(context.config.dataDir, 'postfuchs.sqlite'),
      { readonly: true },
    )
    onTestFinished(() => {
      restored.close()
    })
    expect(restored.prepare('SELECT username FROM user_account').all()).toEqual(
      [{ username: 'anna' }],
    )
    // No session of that time works again; the backup waits to be set up.
    expect(restored.prepare('SELECT count(*) AS n FROM session').get()).toEqual(
      { n: 0 },
    )
    expect(
      restored
        .prepare(
          `SELECT enabled, sftp_password_encrypted AS password,
             webdav_password_encrypted AS webdav, webdav_allow_unencrypted AS webdavPlain,
             ftp_password_encrypted AS ftp, ftp_allow_unencrypted AS ftpPlain
           FROM backup_settings`,
        )
        .all(),
    ).toEqual([
      {
        enabled: 0,
        password: null,
        webdav: null,
        webdavPlain: 0,
        ftp: null,
        ftpPlain: 0,
      },
    ])
    // The old secret files go too: a new scanner key, new sign-ins, keys
    // entered anew, as after a restore onto a new server.
    for (const name of [
      'session-secret',
      'ai-key-secret',
      'backup-key-secret',
      'calendar-key-secret',
      'sftp-host-ed25519',
      'sftp-host-rsa',
    ])
      expect(existsSync(join(context.config.dataDir, name)), name).toBe(false)
    // The database that was there is gone once the restore is done.
    expect(
      readdirSync(context.config.dataDir).filter((name) =>
        name.includes('vor-wiederherstellung'),
      ),
    ).toEqual([])
  })
})
