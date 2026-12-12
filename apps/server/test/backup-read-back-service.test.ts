import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { eq } from 'drizzle-orm'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { folderTarget } from '../src/backup/folder-target.js'
import type { Manifest } from '../src/backup/layout.js'
import { createBackupService } from '../src/backup/service.js'
import { sftpTarget } from '../src/backup/sftp-target.js'
import { BackupError, type TargetSession } from '../src/backup/target.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import {
  backupDamagedCopies,
  backupReadBack,
  backupRuns,
  backupSettings,
  documents,
  userAccounts,
} from '../src/db/schema.js'
import { tempEnvironment } from './fixtures.js'
import { fakeNas } from './nas-fixture.js'

vi.mock(import('../src/backup/folder-target.js'), async (original) => {
  const module = await original()
  return { ...module, folderTarget: vi.fn(module.folderTarget) }
})

vi.mock(import('../src/backup/sftp-target.js'), async (original) => {
  const module = await original()
  return { ...module, sftpTarget: vi.fn(module.sftpTarget) }
})

const actualFolderTarget = folderTarget
const hash = '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
const otherHash =
  '09507d7daba2dfafd38af98f1dd4a51cfd23e5e288b1cfc9242daeb0542c1d33'
const original = `2026/11/${hash}/original.pdf`
const objectPath = `postfuchs-sicherung/objekte/8f/${hash}`
const intact = '%PDF-1.4 Erfundener Brief B, privat'
const altered = '%PDF-1.4 Erfundener Brief X, privat'
const first = '2026-11-22T03:00:00.000Z'
const second = '2026-11-23T03:00:00.000Z'
const earlierFinding = {
  target: 'ordner',
  sha256: '09507d7daba2dfafd38af98f1dd4a51cfd23e5e288b1cfc9242daeb0542c1d33',
  foundAt: '2026-11-21T03:00:00.000Z',
}
const earlierProgress = {
  target: 'ordner',
  prefix: '7',
  updatedAt: '2026-11-22T03:00:00.000Z',
}
const secondProgress = {
  target: 'ordner',
  prefix: '8',
  updatedAt: '2026-11-23T03:00:00.000Z',
}
const secondFinding = {
  target: 'ordner',
  sha256: '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
  foundAt: '2026-11-23T03:00:00.000Z',
}
const extraCopies = [
  ['8f4c0ab0c2c99fcb00b1c432b8597d9eceadc4cb93f0878c409c126beb08d883', 675],
  ['8f999a2aac33be8133b6bbc0d56cc6379e85e1eed9ed2b63312dcbc35f13c945', 140],
  ['8f9b7b15b117d433679db9ea14550f274c29cfb5513560353934a4e0d5b8aa7b', 387],
  ['8fd9ea68067a05c90e2ccd5bef864cd0bf3452a465efe3552f18cea14a5f492d', 1309],
] as const

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function tempFolder() {
  const root = mkdtempSync(join(tmpdir(), 'postfuchs-leseprobe-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function setup() {
  const nas = tempFolder()
  const config = loadConfig({ ...tempEnvironment(), POSTFUCHS_BACKUP_DIR: nas })
  const { db, sqlite } = openDatabase(config.dataDir)
  const warning = vi.fn()
  const logger = Object.assign(Fastify().log, { warn: warning })
  const clock = { at: first, atFinish: undefined as (() => void) | undefined }
  const newService = () =>
    createBackupService({
      sqlite,
      db,
      config,
      logger,
      now: () => {
        clock.atFinish?.()
        return new Date(clock.at)
      },
      folderOnOtherDrive: false,
      tickMs: 0,
    })
  const service = newService()
  onTestFinished(async () => {
    await service.stop()
    sqlite.close()
    vi.mocked(folderTarget).mockReset()
    vi.mocked(sftpTarget).mockReset()
  })
  db.insert(backupSettings)
    .values({
      id: 1,
      enabled: false,
      target: 'ordner',
      keepDays: 1,
      keepWeeks: 0,
      keepMonths: 0,
      keepYears: 0,
      updatedAt: first,
    })
    .run()
  const originalFile = join(config.archiveDir, original)
  mkdirSync(dirname(originalFile), { recursive: true })
  writeFileSync(originalFile, intact)
  writeFileSync(
    join(config.archiveDir, '2026/11/frueher.pdf'),
    'Frühere Fassung',
  )
  db.insert(documents)
    .values({
      sha256: hash,
      source: 'privat',
      originalFileName: 'Erfunden.pdf',
      originalPath: original,
      receivedAt: '2026-11-21 10:00:00',
      ocrStatus: 'complete',
      analysisStatus: 'skipped',
    })
    .run()
  function wrap(wrapSession: (session: TargetSession) => TargetSession) {
    const target = actualFolderTarget({ root: nas, otherDrivesThan: [] })
    vi.mocked(folderTarget).mockReturnValue({
      open: async (signal) => wrapSession(await target.open(signal)),
    })
  }
  async function run(at: string) {
    clock.at = at
    expect(service.runNow()).toBe('started')
    await service.idle()
    return service.status().lastRun
  }
  function findings() {
    return db.select().from(backupDamagedCopies).all()
  }
  function progress() {
    return db
      .select({
        target: backupReadBack.target,
        prefix: backupReadBack.prefix,
        updatedAt: backupReadBack.updatedAt,
      })
      .from(backupReadBack)
      .all()
  }
  return {
    db,
    sqlite,
    nas,
    service,
    newService,
    warning,
    clock,
    wrap,
    run,
    findings,
    progress,
    originalFile,
    object: join(nas, objectPath),
    archive: config.archiveDir,
  }
}

async function prepareSecondRun(context: ReturnType<typeof setup>) {
  await context.run(first)
  context.db.update(backupReadBack).set({ prefix: '7' }).run()
  rmSync(context.originalFile)
  writeFileSync(context.object, altered)
}

function stands(context: ReturnType<typeof setup>) {
  return readdirSync(join(context.nas, 'postfuchs-sicherung/staende')).sort()
}

function orderChecks(session: TargetSession, hashes: readonly string[]) {
  return async (path: string) => {
    const entries = await session.list(path)
    if (path === 'postfuchs-sicherung/objekte/8f') {
      const rank = new Map(hashes.map((name, index) => [name, index]))
      return entries?.sort(
        (a, b) =>
          (rank.get(a.name) ?? hashes.length) -
          (rank.get(b.name) ?? hashes.length),
      )
    }
    if (path === 'postfuchs-sicherung/objekte')
      return entries?.sort(
        (a, b) => Number(b.name === '8f') - Number(a.name === '8f'),
      )
    return entries
  }
}

it('stores prefixes 0, 1 and 2 after three successful runs', async () => {
  const context = setup()
  expect(await context.run('2026-11-22T03:00:00.000Z')).toMatchObject({
    status: 'success',
  })
  expect(context.progress()).toEqual([
    { target: 'ordner', prefix: '0', updatedAt: '2026-11-22T03:00:00.000Z' },
  ])
  expect(await context.run('2026-11-23T03:00:00.000Z')).toMatchObject({
    status: 'success',
  })
  expect(context.progress()).toEqual([
    { target: 'ordner', prefix: '1', updatedAt: '2026-11-23T03:00:00.000Z' },
  ])
  expect(await context.run('2026-11-24T03:00:00.000Z')).toMatchObject({
    status: 'success',
  })
  expect(context.progress()).toEqual([
    { target: 'ordner', prefix: '2', updatedAt: '2026-11-24T03:00:00.000Z' },
  ])
}, 10_000)

it.each(['finish', 'restart'] as const)(
  'records the published run while read-back is waiting (%s)',
  async (ending) => {
    const context = setup()
    await prepareSecondRun(context)
    let markEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    let resume!: () => void
    const resumed = new Promise<void>((resolve) => {
      resume = resolve
    })
    context.wrap((session) => ({
      ...session,
      async checksum(path, size, signal) {
        if (path === objectPath) {
          markEntered()
          await resumed
        }
        return session.checksum(path, size, signal)
      },
    }))

    const run = context.run(second)
    const service =
      ending === 'restart' ? context.newService() : context.service
    let stopping: Promise<void> | undefined
    try {
      await Promise.race([entered, run])
      context.clock.at = '2026-11-23T03:01:00.000Z'
      if (ending === 'restart') {
        // Run startup recovery while the old run is still blocked in checksum.
        stopping = context.service.stop()
        await service.start()
      }
      expect(service.status()).toMatchObject({
        running:
          ending === 'restart'
            ? null
            : { startedAt: '2026-11-23T03:00:00.000Z' },
        lastSuccess: {
          stand: '2026-11-23T03-00-00Z',
          finishedAt: '2026-11-23T03:00:00.000Z',
        },
        lastRun: {
          status: 'success',
          errorKind: null,
          damagedCopies: 0,
          repairedCopies: 0,
        },
      })
      expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
      expect(context.findings()).toEqual([])
      expect(context.progress()).toEqual([earlierProgress])
    } finally {
      resume()
      await stopping
      await run
      if (ending === 'restart') await service.stop()
    }

    expect(await run).toMatchObject({
      status: 'success',
      finishedAt: '2026-11-23T03:00:00.000Z',
      damagedCopies: ending === 'restart' ? 0 : 1,
      repairedCopies: 0,
    })
    expect(context.findings()).toEqual(
      ending === 'restart'
        ? []
        : [
            {
              target: 'ordner',
              sha256:
                '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
              foundAt: '2026-11-23T03:01:00.000Z',
            },
          ],
    )
    expect(context.progress()).toEqual(
      ending === 'restart'
        ? [earlierProgress]
        : [
            {
              target: 'ordner',
              prefix: '8',
              updatedAt: '2026-11-23T03:01:00.000Z',
            },
          ],
    )
  },
  10_000,
)

it('records a fixed success time before the first deletion, even across startup recovery', async () => {
  const context = setup()
  await prepareSecondRun(context)
  const entered = deferred()
  const resume = deferred()
  const remove = vi.fn(async () => {
    entered.resolve()
    await resume.promise
  })
  context.wrap((session) => ({
    ...session,
    async removeFile(path) {
      await remove()
      return session.removeFile(path)
    },
  }))

  const restarted = context.newService()
  const run = context.run(second)
  let stopping: Promise<void> | undefined
  try {
    await Promise.race([entered.promise, run])
    expect(remove).toHaveBeenCalledOnce()
    context.clock.at = '2026-11-23T03:01:00.000Z'
    expect(stands(context)).toEqual([
      '2026-11-22T03-00-00Z',
      '2026-11-23T03-00-00Z',
    ])
    expect(context.service.status().lastRun).toMatchObject({
      status: 'success',
      finishedAt: '2026-11-23T03:00:00.000Z',
    })
    stopping = context.service.stop()
    await restarted.start()
    expect(restarted.status()).toMatchObject({
      lastRun: {
        status: 'success',
        errorKind: null,
        finishedAt: '2026-11-23T03:00:00.000Z',
      },
      lastSuccess: { stand: '2026-11-23T03-00-00Z' },
    })
    expect(context.progress()).toEqual([earlierProgress])
  } finally {
    resume.resolve()
    await stopping
    await run
    await restarted.stop()
  }
  expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
}, 10_000)

it('does not read back copies if recording the publication fails', async () => {
  const context = setup()
  await prepareSecondRun(context)
  context.sqlite.exec(`
    CREATE TRIGGER reject_backup_success BEFORE UPDATE OF status ON backup_run
    WHEN NEW.status = 'success' BEGIN
      SELECT RAISE(ABORT, 'cannot record success');
    END;
  `)
  const checksum = vi.fn<TargetSession['checksum']>()
  context.wrap((session) => ({ ...session, checksum }))

  expect(await context.run(second)).toMatchObject({
    status: 'failed',
    errorKind: 'failed',
  })
  expect(stands(context)).toEqual([
    '2026-11-22T03-00-00Z',
    '2026-11-23T03-00-00Z',
  ])
  expect(checksum).not.toHaveBeenCalled()
  expect(context.progress()).toEqual([earlierProgress])
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_FAILED',
    kind: 'failed',
  })
}, 10_000)

it('publishes the stand when the read-back table is missing', async () => {
  const context = setup()
  await prepareSecondRun(context)
  context.db.insert(backupDamagedCopies).values(earlierFinding).run()
  context.sqlite.exec('DROP TABLE backup_read_back')
  const checksum = vi.fn<TargetSession['checksum']>()
  context.wrap((session) => ({ ...session, checksum }))

  context.clock.at = second
  expect(context.service.runNow()).toBe('started')
  await context.service.idle()

  expect(
    context.db
      .select()
      .from(backupRuns)
      .where(eq(backupRuns.stand, '2026-11-23T03-00-00Z'))
      .get(),
  ).toMatchObject({
    status: 'success',
    finishedAt: '2026-11-23T03:00:00.000Z',
    damagedCopies: 0,
    repairedCopies: 0,
  })
  expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
  expect(checksum).not.toHaveBeenCalled()
  expect(context.findings()).toEqual([earlierFinding])
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_READ_BACK_INCOMPLETE',
    error: 'failed',
  })
}, 10_000)

it('keeps the published run when saving read-back results fails', async () => {
  const context = setup()
  await prepareSecondRun(context)
  context.sqlite.exec(`
    CREATE TRIGGER reject_backup_findings BEFORE UPDATE OF damaged_copies ON backup_run
    WHEN NEW.damaged_copies = 1 BEGIN
      SELECT RAISE(ABORT, 'cannot record findings');
    END;
  `)

  expect(await context.run(second)).toMatchObject({
    status: 'success',
    finishedAt: '2026-11-23T03:00:00.000Z',
    damagedCopies: 0,
    repairedCopies: 0,
  })
  expect(context.findings()).toEqual([])
  expect(context.progress()).toEqual([earlierProgress])
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_READ_BACK_INCOMPLETE',
    error: 'failed',
  })
}, 10_000)

it.each(['postfuchs-sicherung/objekte', 'postfuchs-sicherung/objekte/8f'])(
  'advances the prefix and reports an incomplete read-back when listing %s fails',
  async (folder) => {
    const context = setup()
    await prepareSecondRun(context)
    let published = false
    let listings = 0
    context.wrap((session) => ({
      ...session,
      async rename(from, to) {
        await session.rename(from, to)
        published = true
      },
      async list(path) {
        // The first listing after publication is for pruning.
        if (published && path === folder && ++listings === 2)
          throw new BackupError('failed')
        return session.list(path)
      },
    }))

    expect(await context.run(second)).toMatchObject({ status: 'success' })
    expect(context.warning).toHaveBeenCalledWith({
      code: 'BACKUP_READ_BACK_INCOMPLETE',
      error: 'failed',
    })
    expect(context.progress()).toEqual([secondProgress])
  },
  10_000,
)

it('continues counting consecutive errors after a successful folder listing', async () => {
  const context = setup()
  await prepareSecondRun(context)
  let rootListings = 0
  const failing = new Set([
    'postfuchs-sicherung/objekte/80',
    'postfuchs-sicherung/objekte/81',
    'postfuchs-sicherung/objekte/83',
    'postfuchs-sicherung/objekte/84',
  ])
  context.wrap((session) => ({
    ...session,
    async list(path) {
      if (path === 'postfuchs-sicherung/objekte' && ++rootListings === 2)
        return ['80', '81', '82', '83', '84', '8f'].map((name) => ({
          kind: 'folder',
          name,
        }))
      if (rootListings === 2) {
        if (failing.has(path)) throw new BackupError('failed')
        if (path === 'postfuchs-sicherung/objekte/82') return []
      }
      return session.list(path)
    },
  }))

  expect(await context.run(second)).toMatchObject({
    status: 'success',
    damagedCopies: 0,
    repairedCopies: 0,
  })
  expect(context.findings()).toEqual([])
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_READ_BACK_INCOMPLETE',
    error: 'failed',
  })
}, 10_000)

it.each([false, true])(
  'counts no read error and keeps a prior finding (known: %s)',
  async (known) => {
    const context = setup()
    await context.run(first)
    context.db.update(backupReadBack).set({ prefix: '7' }).run()
    if (known)
      context.db
        .insert(backupDamagedCopies)
        .values({
          target: 'ordner',
          sha256: hash,
          foundAt: '2026-11-21T03:00:00.000Z',
        })
        .run()
    rmSync(context.originalFile)
    writeFileSync(context.object, altered)
    const checksum = vi.fn(async () => {
      throw new BackupError('failed')
    })
    context.wrap((session) => ({ ...session, checksum }))
    expect(await context.run(second)).toMatchObject({
      status: 'success',
      damagedCopies: 0,
      repairedCopies: 0,
    })
    expect(checksum).toHaveBeenCalledWith(
      'postfuchs-sicherung/objekte/8f/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      35,
      expect.any(AbortSignal),
    )
    expect(context.findings()).toEqual(
      known
        ? [
            {
              target: 'ordner',
              sha256:
                '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
              foundAt: '2026-11-21T03:00:00.000Z',
            },
          ]
        : [],
    )
    expect(readFileSync(context.object, 'utf8')).toBe(
      '%PDF-1.4 Erfundener Brief X, privat',
    )
  },
  10_000,
)

it('continues past one timeout, stores a later finding and advances the prefix', async () => {
  const context = setup()
  await prepareSecondRun(context)
  writeFileSync(
    join(context.archive, '2026/11/anlage-675.pdf'),
    'Erfundene Anlage 675',
  )
  const timedOut = vi.fn()
  context.wrap((session) => ({
    ...session,
    list: orderChecks(session, [extraCopies[0][0], hash]),
    async checksum(path, size, signal) {
      if (
        path ===
        'postfuchs-sicherung/objekte/8f/8f4c0ab0c2c99fcb00b1c432b8597d9eceadc4cb93f0878c409c126beb08d883'
      ) {
        timedOut()
        throw new BackupError('timeout')
      }
      return session.checksum(path, size, signal)
    },
  }))
  expect(await context.run(second)).toMatchObject({
    status: 'success',
    damagedCopies: 1,
    repairedCopies: 0,
  })
  expect(timedOut).toHaveBeenCalledOnce()
  expect(context.findings()).toEqual([secondFinding])
  expect(context.progress()).toEqual([secondProgress])
  expect(context.warning).not.toHaveBeenCalledWith(
    expect.objectContaining({ code: 'BACKUP_READ_BACK_INCOMPLETE' }),
  )
}, 10_000)

it.each(['unreachable', 'ETIMEDOUT', 'ECONNREFUSED'] as const)(
  'logs unreachable after three folder read errors and saves the earlier finding (%s)',
  async (failure) => {
    const context = setup()
    await prepareSecondRun(context)
    for (const [, number] of extraCopies)
      writeFileSync(
        join(context.archive, `2026/11/anlage-${number}.pdf`),
        `Erfundene Anlage ${number}`,
      )
    const checked = vi.fn()
    context.wrap((session) => ({
      ...session,
      list: orderChecks(session, [hash, ...extraCopies.map(([name]) => name)]),
      async checksum(path, size, signal) {
        // The new stand is published and the previous one has been pruned.
        expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
        checked(path)
        if (path !== objectPath) {
          if (failure !== 'unreachable')
            throw new BackupError('failed', { cause: { code: failure } })
          throw new BackupError('unreachable')
        }
        return session.checksum(path, size, signal)
      },
    }))
    expect(await context.run(second)).toMatchObject({
      status: 'success',
      damagedCopies: 1,
      repairedCopies: 0,
    })
    expect(checked.mock.calls).toEqual([
      [
        'postfuchs-sicherung/objekte/8f/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      ],
      [
        'postfuchs-sicherung/objekte/8f/8f4c0ab0c2c99fcb00b1c432b8597d9eceadc4cb93f0878c409c126beb08d883',
      ],
      [
        'postfuchs-sicherung/objekte/8f/8f999a2aac33be8133b6bbc0d56cc6379e85e1eed9ed2b63312dcbc35f13c945',
      ],
      [
        'postfuchs-sicherung/objekte/8f/8f9b7b15b117d433679db9ea14550f274c29cfb5513560353934a4e0d5b8aa7b',
      ],
    ])
    expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
    expect(context.progress()).toEqual([secondProgress])
    expect(context.findings()).toEqual([secondFinding])
    expect(context.warning).toHaveBeenCalledWith({
      code: 'BACKUP_READ_BACK_INCOMPLETE',
      error: 'unreachable',
    })
  },
  10_000,
)

it.each(['stop', 'interrupted'] as const)(
  'keeps the published stand when read-back ends with %s',
  async (interruption) => {
    const context = setup()
    await prepareSecondRun(context)
    context.db.insert(backupDamagedCopies).values(earlierFinding).run()
    let markEntered!: () => void
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    context.wrap((session) => ({
      ...session,
      async checksum(path, size, signal) {
        if (path !== objectPath) return session.checksum(path, size, signal)
        markEntered()
        if (interruption === 'stop') {
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve()
            else
              signal?.addEventListener('abort', () => resolve(), { once: true })
          })
        }
        throw new BackupError('interrupted')
      },
    }))
    const run = context.run(second)
    try {
      await Promise.race([entered, run])
      expect(stands(context)).toEqual(['2026-11-23T03-00-00Z'])
    } finally {
      if (interruption === 'stop') await context.service.stop()
    }
    expect(await run).toMatchObject({
      status: 'success',
      errorKind: null,
      damagedCopies: 0,
      repairedCopies: 0,
    })
    expect(context.warning).toHaveBeenCalledWith({
      code: 'BACKUP_READ_BACK_INCOMPLETE',
      error: 'interrupted',
    })
    expect(context.progress()).toEqual([earlierProgress])
    expect(context.findings()).toEqual([earlierFinding])
  },
  10_000,
)

it('stops a folder repair while its source is still being read', async () => {
  const context = setup()
  await context.run(first)
  context.db.update(backupReadBack).set({ prefix: '7' }).run()
  writeFileSync(context.object, altered)
  context.db.insert(backupDamagedCopies).values(earlierFinding).run()
  const entered = deferred()
  const resume = deferred()
  context.wrap((session) => ({
    ...session,
    replaceFile(path, temporary, content, signal) {
      if (path !== objectPath)
        return session.replaceFile(path, temporary, content, signal)
      const source = new Readable({
        read() {
          entered.resolve()
        },
      })
      void resume.promise
        .then(async () => {
          if (source.destroyed) return
          for await (const chunk of content) source.push(chunk)
          source.push(null)
        })
        .catch((error: Error) => source.destroy(error))
      return session.replaceFile(path, temporary, source, signal)
    },
  }))

  const run = context.run(second)
  let stopping: Promise<void> | undefined
  try {
    expect(
      await Promise.race([
        entered.promise.then(() => true),
        run.then(() => false),
      ]),
    ).toBe(true)
    expect(readdirSync(dirname(context.object))).toEqual(
      expect.arrayContaining([expect.stringMatching(/^\.tmp-/u)]),
    )
    stopping = context.service.stop()
    expect(
      await Promise.race([
        stopping.then(() => 'stopped'),
        delay(1_000, 'waiting for source', { ref: false }),
      ]),
    ).toBe('stopped')
  } finally {
    resume.resolve()
    await stopping
    await run
  }

  expect(readFileSync(context.object)).toEqual(
    Buffer.from('%PDF-1.4 Erfundener Brief X, privat'),
  )
  expect(
    readdirSync(dirname(context.object)).filter((name) =>
      name.startsWith('.tmp-'),
    ),
  ).toEqual([])
  expect(await run).toMatchObject({
    status: 'success',
    errorKind: null,
    finishedAt: '2026-11-23T03:00:00.000Z',
    damagedCopies: 0,
    repairedCopies: 0,
  })
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_READ_BACK_INCOMPLETE',
    error: 'interrupted',
  })
  expect(context.progress()).toEqual([earlierProgress])
  expect(context.findings()).toEqual([earlierFinding])
}, 10_000)

it.each(['rename', 'prune', 'before commit'] as const)(
  'keeps findings and prefix when the run stops at %s',
  async (failure) => {
    const context = setup()
    await prepareSecondRun(context)
    context.db.insert(backupDamagedCopies).values(earlierFinding).run()
    const readBack = vi.fn()
    const stopped = vi.fn(() => void context.service.stop())
    context.wrap((session) => ({
      ...session,
      async checksum(path, size, signal) {
        const checksum = await session.checksum(path, size, signal)
        if (path === objectPath) {
          readBack(checksum)
          if (failure === 'before commit') {
            context.clock.atFinish = () => {
              context.clock.atFinish = undefined
              stopped()
            }
          }
        }
        return checksum
      },
      async rename(from, to) {
        if (failure === 'rename') throw new BackupError('failed')
        await session.rename(from, to)
      },
      async removeFile(path) {
        if (failure === 'prune' && path.includes('/2026-11-22T03-00-00Z/')) {
          stopped()
          throw new BackupError('interrupted')
        }
        return session.removeFile(path)
      },
    }))
    expect(await context.run(second)).toMatchObject({
      status: failure === 'rename' ? 'failed' : 'success',
      errorKind: failure === 'rename' ? 'failed' : null,
      damagedCopies: 0,
      repairedCopies: 0,
    })
    expect(readBack).toHaveBeenCalledTimes(failure === 'before commit' ? 1 : 0)
    expect(stopped).toHaveBeenCalledTimes(failure === 'rename' ? 0 : 1)
    if (failure === 'prune')
      expect(context.warning).toHaveBeenCalledWith({
        code: 'BACKUP_PRUNE_FAILED',
      })
    expect(stands(context)).toEqual(
      failure === 'rename'
        ? ['.unfertig-2026-11-23T03-00-00Z', '2026-11-22T03-00-00Z']
        : failure === 'prune'
          ? ['2026-11-22T03-00-00Z', '2026-11-23T03-00-00Z']
          : ['2026-11-23T03-00-00Z'],
    )
    expect(context.findings()).toEqual([earlierFinding])
    expect(context.progress()).toEqual([earlierProgress])
  },
  10_000,
)

it('fails the run like any lost connection when the line drops while replacing a known damaged copy', async () => {
  const context = setup()
  const nas = await fakeNas({ posixRename: true, fsync: true })
  const { local: onNas } = nas
  mkdirSync(onNas('/Sicherung'))
  const { id } = context.db
    .insert(userAccounts)
    .values({
      username: 'anna',
      passwordHash: 'erfunden',
      displayName: 'Anna',
    })
    .returning({ id: userAccounts.id })
    .get()
  await context.service.updateSettings(
    {
      target: 'sftp',
      sftp: {
        host: '127.0.0.1',
        port: nas.port,
        path: '/Sicherung',
        username: nas.username,
        password: nas.password,
      },
      smb: null,
    },
    id,
  )
  await context.service.updateSettings(
    { keepDays: 1, keepWeeks: 0, keepMonths: 0, keepYears: 0 },
    id,
  )
  const key = await context.service.fetchHostKey()
  expect(context.service.confirmHostKey(key.fingerprint, id)).toBe(true)
  expect(await context.run(first)).toMatchObject({
    status: 'success',
    stand: '2026-11-22T03-00-00Z',
  })

  const root = '/Sicherung/postfuchs-sicherung'
  const previous = onNas(`${root}/staende/2026-11-22T03-00-00Z`)
  const manifest = join(previous, 'manifest.json')
  const previousManifest = readFileSync(manifest)
  const { database, files } = JSON.parse(
    previousManifest.toString('utf8'),
  ) as Manifest
  writeFileSync(onNas(`/Sicherung/${objectPath}`), altered)
  const target = `sftp:127.0.0.1:${nas.port}:/Sicherung`
  context.db
    .insert(backupDamagedCopies)
    .values({ target, sha256: hash, foundAt: '2026-11-22T03:00:00.000Z' })
    .run()

  let openedDamagedCopy = false
  const dropped = vi.fn()
  const repairTemporary =
    /^\/Sicherung\/postfuchs-sicherung\/objekte\/8f\/\.tmp-2026-11-23T03-00-00Z-[0-9a-f]{12}$/u
  nas.state.dropConnectionOnOpen = (path) => {
    // The database upload could use the same object folder. Wait for the
    // known damaged copy to be opened for its checksum first.
    if (path === `/Sicherung/${objectPath}`) openedDamagedCopy = true
    if (!openedDamagedCopy || !repairTemporary.test(path)) return false
    dropped(path)
    return true
  }

  await context.run(second)

  expect(dropped).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(repairTemporary),
  )
  expect(statSync(previous).isDirectory()).toBe(true)
  expect(readFileSync(manifest)).toEqual(previousManifest)
  // The dropped replacement left the damaged copy as it was.
  expect(readFileSync(onNas(`/Sicherung/${objectPath}`), 'utf8')).toBe(
    '%PDF-1.4 Erfundener Brief X, privat',
  )
  for (const { sha256 } of [database, ...files])
    expect(
      existsSync(onNas(`${root}/objekte/${sha256.slice(0, 2)}/${sha256}`)),
    ).toBe(true)
  const otherStands = readdirSync(onNas(`${root}/staende`)).filter(
    (name) => name !== '2026-11-22T03-00-00Z',
  )
  expect(otherStands.length).toBeLessThanOrEqual(1)
  for (const name of otherStands) expect(name).toMatch(/^\.unfertig-/u)
  expect(context.service.status().lastRun).toMatchObject({
    status: 'failed',
    errorKind: 'unreachable',
  })
  expect(context.findings()).toEqual([
    {
      target,
      sha256:
        '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
      foundAt: '2026-11-22T03:00:00.000Z',
    },
  ])
}, 10_000)

it('keeps the findings, repair notice and prefix of each target separate', async () => {
  const context = setup()
  await context.run(first)
  context.db.update(backupReadBack).set({ prefix: '7' }).run()
  writeFileSync(context.object, altered)
  const obsolete = join(context.archive, '2026/11/frueher.pdf')
  rmSync(obsolete)
  // A missing original leaves a finding. The old stand still carries it.
  rmSync(context.originalFile)
  expect(await context.run(second)).toMatchObject({
    status: 'success',
    damagedCopies: 1,
    repairedCopies: 0,
  })
  const found = {
    target: 'ordner',
    sha256: '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
    foundAt: '2026-11-23T03:00:00.000Z',
  }
  expect(context.findings()).toEqual([found])
  expect(context.service.status().damagedCopies).toEqual({
    foundAt: '2026-11-23T03:00:00.000Z',
    remaining: 1,
    repaired: 0,
  })
  expect(context.warning).toHaveBeenCalledWith({
    code: 'BACKUP_DAMAGED_COPIES',
    copies: 1,
    repaired: 0,
    remaining: 1,
  })

  writeFileSync(context.originalFile, intact)
  const diskB = tempFolder()
  const diskC = tempFolder()
  vi.mocked(sftpTarget).mockImplementation(({ path }) =>
    actualFolderTarget({
      root: path === '/Ziel-B' ? diskB : diskC,
      otherDrivesThan: [],
    }),
  )
  const account = context.db
    .insert(userAccounts)
    .values({
      username: 'anna',
      passwordHash: 'erfunden',
      displayName: 'Anna',
    })
    .returning({ id: userAccounts.id })
    .get()
  async function setSftp(path: string) {
    await context.service.updateSettings(
      {
        target: 'sftp',
        sftp: {
          host: 'localhost',
          port: 22,
          path,
          username: 'sicherung',
          password: 'Erfunden-1234',
        },
        smb: null,
      },
      account.id,
    )
    await context.service.updateSettings(
      { keepDays: 1, keepWeeks: 0, keepMonths: 0, keepYears: 0 },
      account.id,
    )
    context.db
      .update(backupSettings)
      .set({ hostKey: 'AAAA' })
      .where(eq(backupSettings.id, 1))
      .run()
  }
  await setSftp('/Ziel-B')
  expect(context.service.status().damagedCopies).toBeNull()
  await context.run('2026-11-24T03:00:00.000Z')
  rmSync(context.originalFile)
  mkdirSync(join(diskB, 'postfuchs-sicherung/objekte/09'), { recursive: true })
  writeFileSync(
    join(diskB, 'postfuchs-sicherung/objekte/09', otherHash),
    'Frühere Fassung',
  )
  expect(await context.run('2026-11-25T03:00:00.000Z')).toMatchObject({
    status: 'success',
    files: 1,
    damagedCopies: 0,
    repairedCopies: 0,
  })
  const stand = join(
    diskB,
    'postfuchs-sicherung/staende/2026-11-25T03-00-00Z/manifest.json',
  )
  const list: unknown = JSON.parse(readFileSync(stand, 'utf8'))
  expect(list).toMatchObject({
    files: [
      {
        path: '2026/11/8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32/original.pdf',
        sha256:
          '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
        size: 35,
      },
    ],
  })
  expect(
    readdirSync(join(diskB, 'postfuchs-sicherung/objekte/09')),
  ).not.toContain(
    '09507d7daba2dfafd38af98f1dd4a51cfd23e5e288b1cfc9242daeb0542c1d33',
  )
  expect(readdirSync(join(diskB, 'postfuchs-sicherung/staende'))).toEqual([
    '2026-11-25T03-00-00Z',
  ])
  expect(context.findings()).toEqual([found])
  expect(context.progress()).toEqual([
    { target: 'ordner', prefix: '8', updatedAt: '2026-11-23T03:00:00.000Z' },
    {
      target: 'sftp:localhost:22:/Ziel-B',
      prefix: '1',
      updatedAt: '2026-11-25T03:00:00.000Z',
    },
  ])

  // The stored finding is repaired even outside the prefix of this run.
  writeFileSync(context.originalFile, intact)
  writeFileSync(join(diskB, objectPath), altered)
  context.db
    .insert(backupDamagedCopies)
    .values({ ...found, target: 'sftp:localhost:22:/Ziel-B' })
    .run()
  expect(await context.run('2026-11-26T03:00:00.000Z')).toMatchObject({
    status: 'success',
    repairedCopies: 1,
  })
  expect(context.findings()).toEqual([found])
  await setSftp('/Ziel-C')
  expect(await context.run('2026-11-26T03:00:00.000Z')).toMatchObject({
    status: 'success',
  })
  expect(context.service.status().damagedCopies).toBeNull()
  await setSftp('/Ziel-B')
  expect(context.service.status().damagedCopies).toEqual({
    foundAt: '2026-11-26T03:00:00.000Z',
    remaining: 0,
    repaired: 1,
  })

  context.db.update(backupSettings).set({ target: 'ordner' }).run()
  expect(await context.run('2026-11-27T03:00:00.000Z')).toMatchObject({
    repairedCopies: 1,
  })
  expect(context.findings()).toEqual([])
  expect(context.service.status().damagedCopies).toEqual({
    foundAt: '2026-11-27T03:00:00.000Z',
    remaining: 0,
    repaired: 1,
  })
  expect(await context.run('2026-11-28T03:00:00.000Z')).toMatchObject({
    status: 'success',
    repairedCopies: 0,
  })
  expect(context.service.status().damagedCopies).toBeNull()
}, 15_000)
