import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  BackupCertificateWay,
  BackupRemoteUpdate,
  BackupSettingsUpdate,
  BackupStatus,
} from '@postfuchs/shared'
import Database from 'better-sqlite3'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { ftpTarget } from '../src/backup/ftp-target.js'
import { restoreFromRemote } from '../src/backup/restore-remote.js'
import { RestoreError } from '../src/backup/restore.js'
import { webdavTarget } from '../src/backup/webdav-target.js'
import { loadConfig, Secret } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import { runRestoreCommand } from '../src/restore.js'
import { apiClient } from './api-client.js'
import { tempEnvironment } from './fixtures.js'
import {
  ftpPassword,
  ftpTlsFixture,
  ftpUser,
  startFtpServer,
} from './ftp-fixture.js'
import {
  startWebDavServer,
  webdavPassword,
  webdavUser,
} from './webdav-fixture.js'

// From fixtures/backup-tls/README.md.
const selfSigned =
  '04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9'
const otherCertificate =
  '98:1E:D0:D9:6E:7B:7B:1F:81:64:FE:ED:F6:ED:98:97:1C:39:73:86:ED:E8:DA:9C:F1:76:D1:FA:9A:10:41:B3'
const trustedCertificate =
  'E3:10:A3:47:62:60:38:BD:F7:9A:3E:F7:E3:A9:8E:10:FF:56:86:AC:C8:51:B3:F7:7A:78:57:C0:2A:4B:08:24'

const originalHash =
  '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32'
const originalPath = `2026/11/${originalHash}/original.pdf`
const searchablePath = `2026/11/${originalHash}/durchsuchbar.pdf`

async function backupApp(certificateAuthorities?: string[]) {
  const config = loadConfig(tempEnvironment())
  const clock = { now: new Date('2026-11-23T02:00:00.000Z') }
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { start: false },
      now: () => clock.now,
      backup: {
        tickMs: 0,
        webdavOperationMs: 5_000,
        ftpOperationMs: 5_000,
        certificateTimeoutMs: 5_000,
        certificateAuthorities,
      },
    },
  )
  onTestFinished(() => app.close())
  const api = apiClient(app)
  await api.signUp('anna', 'Erfundenes-Test-Passwort-7')
  return { app, api, config, clock }
}

type Context = Awaited<ReturnType<typeof backupApp>>
type Certificate = 'selbst' | 'anderes' | 'gueltig'

async function startNas(
  kind: BackupCertificateWay,
  certificate?: Certificate,
  beforeUpload?: () => Promise<void>,
) {
  if (kind === 'webdav') {
    const nas = await startWebDavServer(certificate, { beforeUpload })
    return {
      port: nas.port,
      directory: nas.directory,
      username: webdavUser,
      password: webdavPassword,
      connections: () => nas.connections,
      logins: () =>
        nas.requests.filter(({ authorization }) => authorization).length,
      setCertificate: nas.setCertificate,
    }
  }
  const nas = await startFtpServer({
    certificate,
    beforeUpload,
    requireTls: certificate !== undefined,
  })
  return {
    port: nas.port,
    directory: nas.directory,
    username: ftpUser,
    password: ftpPassword,
    connections: () => nas.connections,
    logins: () =>
      nas.commands.filter((command) => command === 'USER' || command === 'PASS')
        .length,
    setCertificate: nas.setCertificate,
  }
}

async function seedArchive({ config }: Context) {
  const original = join(config.archiveDir, originalPath)
  await mkdir(dirname(original), { recursive: true })
  await writeFile(original, '%PDF-1.4 Erfundener Brief B, privat')
  await writeFile(
    join(config.archiveDir, searchablePath),
    '%PDF-1.4 Erfundener Brief B, durchsuchbar',
  )
  const { db, sqlite } = openDatabase(config.dataDir)
  try {
    db.insert(documents)
      .values({
        sha256: originalHash,
        source: 'privat',
        originalFileName: 'Erfundener Brief B.pdf',
        originalPath,
        receivedAt: '2026-11-20 10:00:00',
        ocrStatus: 'complete',
        analysisStatus: 'skipped',
      })
      .run()
  } finally {
    sqlite.close()
  }
}

async function status({ api }: Context) {
  const response = await api.send('GET', '/api/backup')
  expect(response.statusCode).toBe(200)
  return response.json<BackupStatus>()
}

async function runNow(context: Context) {
  const response = await context.api.send('POST', '/api/backup/run')
  expect(response.statusCode).toBe(202)
  await context.app.backupService.idle()
  return status(context)
}

describe.each(['webdav', 'ftp'] as const)('%s backup service', (kind) => {
  function settings(
    nas: Pick<BackupRemoteUpdate, 'port' | 'username' | 'password'>,
    overrides: Partial<BackupRemoteUpdate> = {},
  ): BackupSettingsUpdate {
    const { port, username, password } = nas
    return {
      target: kind,
      sftp: null,
      smb: null,
      [kind]: {
        host: '127.0.0.1',
        port,
        path: '',
        username,
        password,
        encryption: 'tls',
        allowUnencrypted: false,
        ...overrides,
      },
    }
  }

  async function save(context: Context, update: BackupSettingsUpdate) {
    const response = await context.api.send(
      'PUT',
      '/api/backup/settings',
      update,
    )
    expect(response.statusCode).toBe(200)
    const enabled = await context.api.send('PATCH', '/api/backup/settings', {
      enabled: true,
    })
    expect(enabled.statusCode).toBe(200)
    return enabled.json<BackupStatus>()
  }

  function fetchCertificate({ api }: Context) {
    return api.send('POST', '/api/backup/certificate/fetch', { target: kind })
  }

  function confirm({ api }: Context, fingerprint: string) {
    return api.send('POST', '/api/backup/certificate/confirm', {
      target: kind,
      fingerprint,
    })
  }

  async function confirmSelfSigned(context: Context) {
    const fetched = await fetchCertificate(context)
    expect(fetched.statusCode).toBe(200)
    expect(fetched.json()).toEqual({
      fingerprint: selfSigned,
      validTo: '2046-11-30T23:16:54.000Z',
      trusted: false,
      reason: 'self-signed',
    })
    expect((await confirm(context, selfSigned)).statusCode).toBe(200)
  }

  it('fetches without logging in, publishes a stand after confirmation and restores it directly', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await seedArchive(context)
    await mkdir(join(nas.directory, 'Post Fuchs'))
    await save(context, settings(nas, { path: '/Post Fuchs' }))
    const unconfirmed = await confirm(context, selfSigned)
    expect(unconfirmed.statusCode).toBe(409)
    expect(unconfirmed.json().code).toBe('certificate-changed')
    await confirmSelfSigned(context)
    expect(nas.logins()).toBe(0)
    expect((await status(context))[kind]?.certificate).toEqual({
      fingerprint: selfSigned,
      confirmedAt: '2026-11-23T02:00:00.000Z',
    })

    expect((await runNow(context)).lastRun).toMatchObject({
      status: 'success',
      stand: '2026-11-23T02-00-00Z',
      errorKind: null,
      files: 2,
    })
    const stands = join(nas.directory, 'Post Fuchs/postfuchs-sicherung/staende')
    expect(await readdir(stands)).toEqual(['2026-11-23T02-00-00Z'])
    expect(await readdir(join(stands, '2026-11-23T02-00-00Z'))).toEqual([
      'manifest.json',
    ])

    const restored = loadConfig(tempEnvironment())
    const target = kind === 'webdav' ? webdavTarget : ftpTarget
    const remote = target({
      host: '127.0.0.1',
      port: nas.port,
      encryption: 'tls',
      path: '/Post Fuchs',
      username: nas.username,
      password: new Secret(nas.password),
      trust: { pinned: selfSigned },
      operationMs: 5_000,
    })
    expect(
      await restoreFromRemote(
        { open: remote.open, connectionErrors: {} },
        {
          archiveDir: restored.archiveDir,
          dataDir: restored.dataDir,
          stand: '2026-11-23T02-00-00Z',
        },
        () => undefined,
      ),
    ).toMatchObject({
      stand: '2026-11-23T02-00-00Z',
      files: 2,
      missingOriginals: 0,
    })
    expect(
      await readFile(join(restored.archiveDir, originalPath), 'utf8'),
    ).toBe('%PDF-1.4 Erfundener Brief B, privat')
    expect(
      await readFile(join(restored.archiveDir, searchablePath), 'utf8'),
    ).toBe('%PDF-1.4 Erfundener Brief B, durchsuchbar')
    const db = new Database(join(restored.dataDir, 'postfuchs.sqlite'), {
      readonly: true,
      fileMustExist: true,
    })
    try {
      expect(
        db.prepare('SELECT source, original_file_name FROM document').all(),
      ).toEqual([
        { source: 'privat', original_file_name: 'Erfundener Brief B.pdf' },
      ])
    } finally {
      db.close()
    }
  })

  it('keeps the previous week and resumes pruning after a future stand is removed', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))
    const tiers = await context.api.send('PATCH', '/api/backup/settings', {
      keepDays: 1,
      keepWeeks: 2,
      keepMonths: 0,
      keepYears: 0,
    })
    expect(tiers.statusCode).toBe(200)
    await confirmSelfSigned(context)

    for (const date of ['2026-11-28', '2026-11-29', '2026-11-30']) {
      context.clock.now = new Date(`${date}T02:00:00.000Z`)
      expect((await runNow(context)).lastRun?.status, date).toBe('success')
    }
    const stands = join(nas.directory, 'postfuchs-sicherung/staende')
    expect((await readdir(stands)).sort()).toEqual([
      '2026-11-29T02-00-00Z',
      '2026-11-30T02-00-00Z',
    ])

    const future = join(stands, '2036-01-01T00-00-00Z')
    await cp(join(stands, '2026-11-30T02-00-00Z'), future, { recursive: true })
    context.clock.now = new Date('2026-12-01T02:00:00.000Z')
    const held = await runNow(context)
    expect(held.lastRun?.status).toBe('success')
    expect(held.notice).toEqual({
      kind: 'prune-held',
      lastSuccessAt: '2026-12-01T02:00:00.000Z',
    })
    expect((await readdir(stands)).sort()).toEqual([
      '2026-11-29T02-00-00Z',
      '2026-11-30T02-00-00Z',
      '2026-12-01T02-00-00Z',
      '2036-01-01T00-00-00Z',
    ])

    await rm(future, { recursive: true })
    context.clock.now = new Date('2026-12-02T02:00:00.000Z')
    const resumed = await runNow(context)
    expect(resumed.lastRun?.status).toBe('success')
    expect(resumed.notice).toBeNull()
    expect((await readdir(stands)).sort()).toEqual([
      '2026-11-29T02-00-00Z',
      '2026-12-02T02-00-00Z',
    ])
  })

  it('reports an unconfirmed certificate without sending a login', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))

    const failed = await runNow(context)
    expect(failed.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'certificate-unconfirmed',
    })
    expect(failed.notice).toEqual({
      kind: 'certificate-unconfirmed',
      lastSuccessAt: null,
    })
    expect(failed.nextAttemptAt).toBe('2026-11-24T02:00:00.000Z')
    expect(nas.logins()).toBe(0)
    expect(await readdir(nas.directory)).toEqual([])
  })

  it('records a changed certificate and resumes only after confirmation', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))
    await confirmSelfSigned(context)
    expect((await runNow(context)).lastRun?.status).toBe('success')
    const loginsBeforeChange = nas.logins()
    await nas.setCertificate('anderes')
    context.clock.now = new Date('2026-11-24T02:00:00.000Z')

    const failed = await runNow(context)
    expect(failed.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'certificate-changed',
    })
    expect(failed[kind]?.changedCertificate).toEqual({
      fingerprint: otherCertificate,
      seenAt: '2026-11-24T02:00:00.000Z',
    })
    expect(failed.notice).toEqual({
      kind: 'certificate-changed',
      lastSuccessAt: '2026-11-23T02:00:00.000Z',
    })
    expect(nas.logins() - loginsBeforeChange).toBe(0)
    const unconfirmed = await confirm(context, otherCertificate)
    expect(unconfirmed.statusCode).toBe(409)
    expect(unconfirmed.json().code).toBe('certificate-changed')
    expect((await fetchCertificate(context)).json()).toMatchObject({
      fingerprint: otherCertificate,
      trusted: false,
      reason: 'self-signed',
    })
    expect(nas.logins() - loginsBeforeChange).toBe(0)
    context.clock.now = new Date('2026-11-24T02:01:00.000Z')
    const confirmed = await confirm(context, otherCertificate)
    expect(confirmed.statusCode).toBe(200)
    expect(confirmed.json<BackupStatus>()[kind]).toMatchObject({
      certificate: {
        fingerprint: otherCertificate,
        confirmedAt: '2026-11-24T02:01:00.000Z',
      },
      changedCertificate: null,
    })
    expect((await runNow(context)).lastRun?.status).toBe('success')
  })

  it('accepts a trusted certificate and clears an earlier pin only when confirmed', async () => {
    const nas = await startNas(kind, 'gueltig')
    const context = await backupApp([await ftpTlsFixture('ca.pem')])
    await save(context, settings(nas))
    expect((await runNow(context)).lastRun?.status).toBe('success')
    const loginCount = nas.logins()
    expect((await fetchCertificate(context)).json()).toEqual({
      fingerprint: trustedCertificate,
      validTo: '2046-11-30T23:16:54.000Z',
      trusted: true,
      reason: null,
    })
    expect(nas.logins() - loginCount).toBe(0)

    await nas.setCertificate('selbst')
    await confirmSelfSigned(context)
    await nas.setCertificate('gueltig')
    context.clock.now = new Date('2026-11-24T02:00:00.000Z')
    const failed = await runNow(context)
    expect(failed.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'certificate-changed',
    })
    expect(failed[kind]?.changedCertificate?.fingerprint).toBe(
      trustedCertificate,
    )
    expect(nas.logins() - loginCount).toBe(0)
    expect((await fetchCertificate(context)).json()).toMatchObject({
      fingerprint: trustedCertificate,
      trusted: true,
    })
    expect((await status(context))[kind]?.certificate?.fingerprint).toBe(
      selfSigned,
    )
    context.clock.now = new Date('2026-11-24T02:01:00.000Z')
    const accepted = await confirm(context, trustedCertificate)
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json<BackupStatus>()[kind]).toMatchObject({
      certificate: null,
      changedCertificate: null,
    })
    expect((await runNow(context)).lastRun?.status).toBe('success')
  })

  it('makes no unencrypted connection until consent for the saved endpoint is stored', async () => {
    const nas = await startNas(kind)
    const context = await backupApp()
    const plain = { encryption: 'none' } as const
    const consent = { ...plain, allowUnencrypted: true, password: '' }
    await save(context, settings(nas, plain))

    const failed = await runNow(context)
    expect(failed.lastRun).toMatchObject({
      status: 'failed',
      errorKind: 'unencrypted-not-allowed',
    })
    expect(failed.nextAttemptAt).toBe('2026-11-24T02:00:00.000Z')
    expect(nas.connections()).toBe(0)

    context.clock.now = new Date('2026-11-23T02:01:00.000Z')
    expect(
      (await save(context, settings(nas, consent)))[kind]?.allowUnencrypted,
    ).toBe(true)
    expect((await runNow(context)).lastRun?.status).toBe('success')
    expect(
      await readdir(join(nas.directory, 'postfuchs-sicherung/staende')),
    ).toEqual(['2026-11-23T02-01-00Z'])

    const newPort = { ...consent, port: 2345 }
    expect((await save(context, settings(nas, newPort)))[kind]).toMatchObject({
      allowUnencrypted: false,
      passwordSet: true,
    })
    expect(
      (await save(context, settings(nas, newPort)))[kind]?.allowUnencrypted,
    ).toBe(true)
    expect(
      (await save(context, settings(nas, { ...newPort, host: 'localhost' })))[
        kind
      ],
    ).toMatchObject({
      allowUnencrypted: false,
      passwordSet: false,
    })
  })

  it('clears confirmed and pending certificates when the port or address changes', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))
    await confirmSelfSigned(context)
    expect((await fetchCertificate(context)).statusCode).toBe(200)

    const newPort = await save(
      context,
      settings(nas, { port: 2345, password: '' }),
    )
    expect(newPort[kind]).toMatchObject({
      certificate: null,
      changedCertificate: null,
      passwordSet: true,
      allowUnencrypted: false,
    })
    await save(context, settings(nas, { password: '' }))
    const unconfirmed = await confirm(context, selfSigned)
    expect(unconfirmed.statusCode).toBe(409)
    expect(unconfirmed.json().code).toBe('certificate-changed')

    await confirmSelfSigned(context)
    const newAddress = await save(
      context,
      settings(nas, { host: 'localhost', password: '' }),
    )
    expect(newAddress[kind]).toMatchObject({
      certificate: null,
      changedCertificate: null,
      passwordSet: false,
      allowUnencrypted: false,
    })
  })

  it('stores no consent and drops the certificate when only the encryption changes', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))
    await confirmSelfSigned(context)
    const switched = await save(
      context,
      settings(nas, {
        encryption: 'none',
        allowUnencrypted: true,
        password: '',
      }),
    )
    expect(switched[kind]).toMatchObject({
      encryption: 'none',
      certificate: null,
      passwordSet: true,
      allowUnencrypted: false,
    })
  })

  it('rejects a public address and exposes only passwordSet', async () => {
    const context = await backupApp()
    const login = {
      port: 1234,
      username: 'sicherung',
      password: 'Erfundenes-NAS-Passwort-8',
    }
    const response = await context.api.send(
      'PUT',
      '/api/backup/settings',
      settings(login, { host: '192.0.2.17' }),
    )
    expect(response.statusCode).toBe(409)
    expect(response.json().code).toBe('backup-outside-home-network')
    expect(response.json().params).toEqual({ exampleAddress: '192.168.x.y' })
    expect((await status(context))[kind]).toBeNull()
    await save(context, settings(login))
    const saved = await status(context)
    expect(saved[kind]).toEqual({
      host: '127.0.0.1',
      port: 1234,
      encryption: 'tls',
      path: '',
      username: 'sicherung',
      passwordSet: true,
      allowUnencrypted: false,
      certificate: null,
      changedCertificate: null,
    })
    expect(JSON.stringify(saved)).not.toContain('Erfundenes-NAS-Passwort-8')
  })

  it.each(['password', 'consent'] as const)(
    'interrupts an upload when access changes (%s)',
    async (change) => {
      let uploading = false
      let release!: () => void
      const uploadPaused = new Promise<void>((resolve) => {
        release = resolve
      })
      const nas = await startNas(kind, undefined, () => {
        uploading = true
        return uploadPaused
      })
      const context = await backupApp()
      await seedArchive(context)
      await save(context, settings(nas, { encryption: 'none' }))
      const allowed = {
        encryption: 'none',
        allowUnencrypted: true,
        password: '',
      } as const
      await save(context, settings(nas, allowed))

      try {
        const response = await context.api.send('POST', '/api/backup/run')
        expect(response.statusCode).toBe(202)
        await vi.waitFor(() => expect(uploading).toBe(true), { timeout: 4_000 })
        const loginsBeforeChange = nas.logins()
        const saved = await save(
          context,
          settings(
            nas,
            change === 'password'
              ? { ...allowed, password: 'Erfundenes-Neues-NAS-Passwort-9' }
              : { ...allowed, allowUnencrypted: false },
          ),
        )
        expect(saved.running).toBeNull()
        expect(saved.lastRun).toMatchObject({
          status: 'failed',
          errorKind: 'interrupted',
        })
        const stands = await readdir(
          join(nas.directory, 'postfuchs-sicherung/staende'),
        )
        expect(stands.filter((name) => !name.startsWith('.unfertig-'))).toEqual(
          [],
        )
        // Nothing, not even the clean-up, logs in again with the old access.
        release()
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(nas.logins() - loginsBeforeChange).toBe(0)
      } finally {
        release()
      }
    },
  )

  it('drops consent when another way is chosen in between', async () => {
    const nas = await startNas(kind)
    const context = await backupApp()
    const allowed = {
      encryption: 'none',
      allowUnencrypted: true,
      password: '',
    } as const
    await save(context, settings(nas, { encryption: 'none' }))
    expect(
      (await save(context, settings(nas, allowed)))[kind]?.allowUnencrypted,
    ).toBe(true)
    const otherWay = await save(context, {
      ...settings(nas, allowed),
      target: 'smb',
      smb: {
        host: '127.0.0.1',
        share: 'Sicherung',
        path: '',
        username: 'sicherung',
        password: 'Erfundenes-SMB-Passwort-3',
        allowUnencrypted: false,
      },
      [kind]: null,
    })
    expect(otherWay[kind]?.allowUnencrypted).toBe(false)
    // Back to the first way: consent must be given again, after saving it.
    expect(
      (await save(context, settings(nas, allowed)))[kind]?.allowUnencrypted,
    ).toBe(false)
    expect(
      (await save(context, settings(nas, allowed)))[kind]?.allowUnencrypted,
    ).toBe(true)
  })

  it('stops a running connection check when consent is withdrawn', async () => {
    let uploading = false
    let release!: () => void
    const uploadPaused = new Promise<void>((resolve) => {
      release = resolve
    })
    const nas = await startNas(kind, undefined, () => {
      uploading = true
      return uploadPaused
    })
    const context = await backupApp()
    const allowed = {
      encryption: 'none',
      allowUnencrypted: true,
      password: '',
    } as const
    await save(context, settings(nas, { encryption: 'none' }))
    await save(context, settings(nas, allowed))
    try {
      const check = context.api.send('POST', '/api/backup/check')
      await vi.waitFor(() => expect(uploading).toBe(true), { timeout: 4_000 })
      const loginsBeforeChange = nas.logins()
      await save(
        context,
        settings(nas, { ...allowed, allowUnencrypted: false }),
      )
      // The check has ended by the time the change is saved.
      const settled = await Promise.race([
        check.then((response) => response.json<unknown>()),
        new Promise((resolve) => setTimeout(() => resolve('still running'), 0)),
      ])
      expect(settled).toEqual({ ok: false, errorKind: 'interrupted' })
      release()
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(nas.logins() - loginsBeforeChange).toBe(0)
    } finally {
      release()
    }
  })

  it('shows the certificate fingerprint in the restore command and lists stands with the pin', async () => {
    const nas = await startNas(kind, 'selbst')
    const context = await backupApp()
    await save(context, settings(nas))
    const args = [
      `--${kind}`,
      `${kind === 'webdav' ? 'https' : 'ftp'}://127.0.0.1:${nas.port}/`,
      '--benutzer',
      nas.username,
      '--liste',
    ]
    const output = vi.fn()
    const options = { env: tempEnvironment(), password: nas.password, output }
    const error = await runRestoreCommand(args, options).catch(
      (failure: unknown) => failure,
    )
    expect(error).toBeInstanceOf(RestoreError)
    expect(error).toMatchObject({
      message: expect.stringContaining(
        '04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9',
      ),
    })
    expect(nas.logins()).toBe(0)
    await confirmSelfSigned(context)
    expect((await runNow(context)).lastRun?.status).toBe('success')
    await runRestoreCommand([...args, '--fingerabdruck', selfSigned], options)
    expect(output).toHaveBeenCalledExactlyOnceWith(
      'Fertige Stände (neueste zuerst):\n2026-11-23T02-00-00Z',
    )
  })
})

it('rejects an HTTP restore before opening any connection without consent', async () => {
  const nas = await startWebDavServer()
  await expect(
    runRestoreCommand(
      [
        '--webdav',
        `http://127.0.0.1:${nas.port}/`,
        '--benutzer',
        webdavUser,
        '--liste',
      ],
      { password: webdavPassword },
    ),
  ).rejects.toThrow('Benutzername und Passwort lesbar durchs Heimnetz')
  expect(nas.connections).toBe(0)
})

it('tries explicit TLS without logging in when the FTP server refuses encryption', async () => {
  const nas = await startFtpServer({ refuseAuthTls: true })
  const context = await backupApp()
  const saved = await context.api.send('PUT', '/api/backup/settings', {
    target: 'ftp',
    sftp: null,
    smb: null,
    ftp: {
      host: '127.0.0.1',
      port: nas.port,
      encryption: 'tls',
      path: '',
      username: ftpUser,
      password: ftpPassword,
      allowUnencrypted: false,
    },
  })
  expect(saved.statusCode).toBe(200)
  const fetched = await context.api.send(
    'POST',
    '/api/backup/certificate/fetch',
    { target: 'ftp' },
  )
  expect(fetched.statusCode).toBe(502)
  expect(fetched.json()).toEqual({
    errorKind: 'encryption-unavailable',
    code: 'ftps-unavailable',
    message: 'Das NAS bietet kein FTP mit Verschlüsselung (FTPS) an.',
  })
  expect(nas.commands).toEqual(['AUTH'])
  await expect(
    runRestoreCommand(
      [
        '--ftp',
        `ftp://127.0.0.1:${nas.port}/`,
        '--benutzer',
        ftpUser,
        '--liste',
      ],
      { password: ftpPassword },
    ),
  ).rejects.toThrow('Das NAS bietet kein FTP mit Verschlüsselung (FTPS) an.')
  expect(nas.commands).toEqual(['AUTH', 'AUTH'])
})

it('reads the folder of an ftp:// address relative to the login folder', async () => {
  const nas = await startFtpServer({ loginFolder: '/home/postfuchs' })
  const backup = join(
    nas.directory,
    'home/postfuchs/Sicherung/postfuchs-sicherung',
  )
  for (const folder of ['staende', 'objekte'])
    await mkdir(join(backup, folder), { recursive: true })
  const output = vi.fn()
  const options = {
    env: tempEnvironment(),
    password: ftpPassword,
    output,
    warning: vi.fn(),
  }
  const list = (address: string) =>
    runRestoreCommand(
      [
        '--ftp',
        `ftp://127.0.0.1:${nas.port}${address}`,
        '--benutzer',
        ftpUser,
        '--unverschluesselt',
        '--liste',
      ],
      options,
    )
  await list('/Sicherung')
  await list('//home/postfuchs/Sicherung')
  expect(output.mock.calls).toEqual([
    ['Die Sicherung enthält noch keinen fertigen Stand.'],
    ['Die Sicherung enthält noch keinen fertigen Stand.'],
  ])
  await expect(list('//Sicherung')).rejects.toThrow(
    'Den angegebenen Ordner gibt es auf dem NAS nicht.',
  )
})

it('drops consent for an unencrypted Windows share when another way is chosen in between', async () => {
  const context = await backupApp()
  const smb = {
    host: '127.0.0.1',
    share: 'Sicherung',
    path: '',
    username: 'sicherung',
    password: '',
    allowUnencrypted: true,
  }
  const smbSettings = {
    target: 'smb',
    sftp: null,
    webdav: null,
    ftp: null,
    smb,
  } as const
  async function smbConsent(update: BackupSettingsUpdate) {
    const response = await context.api.send(
      'PUT',
      '/api/backup/settings',
      update,
    )
    expect(response.statusCode).toBe(200)
    return response.json<BackupStatus>().smb?.allowUnencrypted
  }
  await smbConsent({
    ...smbSettings,
    smb: {
      ...smb,
      password: 'Erfundenes-SMB-Passwort-4',
      allowUnencrypted: false,
    },
  })
  expect(await smbConsent(smbSettings)).toBe(true)
  expect(
    await smbConsent({
      ...smbSettings,
      target: 'webdav',
      smb: null,
      webdav: {
        host: '127.0.0.1',
        port: 443,
        encryption: 'tls',
        path: '',
        username: 'sicherung',
        password: 'Erfundenes-NAS-Passwort-12',
        allowUnencrypted: false,
      },
    }),
  ).toBe(false)
  // Back to the Windows share: consent must be given again, after saving it.
  expect(await smbConsent(smbSettings)).toBe(false)
  expect(await smbConsent(smbSettings)).toBe(true)
})
