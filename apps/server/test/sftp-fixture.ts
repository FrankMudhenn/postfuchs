import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { eq } from 'drizzle-orm'
import { Client, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import { expect, onTestFinished, vi } from 'vitest'
import { scannerSettingsSchema } from '@postfuchs/shared'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import type { ReceiverLimits } from '../src/sftp/receiver.js'
import { apiClient } from './api-client.js'
import { dummyKey } from './analysis-fixture.js'
import { fakeAnthropic } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { waitLimit } from './ingestion-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

export const scannerPassword = 'Erfunden-Scanner-42!'
export const userPassword = 'erfundenes-Passwort-1'

function fakeTools(): PdfTools {
  return {
    pageCount: async () => 1,
    recognize: async (original, output) =>
      writeFile(
        output,
        Buffer.concat([await readFile(original), Buffer.from('\n% OCR\n')]),
      ),
    extractText: async () => 'Erfundener Brief',
    renderThumbnails: async (_pdf, prefix) =>
      writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
    imagesToPdf: async () => {
      throw new Error('Hier werden keine Fotos erwartet.')
    },
  }
}

type Reply = Parameters<typeof fakeAnthropic>[number]

/**
 * PostFuchs with the SFTP receiver on a free port of 127.0.0.1, one signed-in
 * household account and one scanner account "scanner". The scan folders
 * would only take a file after an hour of no change: whatever comes in fast
 * came through the receiver.
 */
export async function receiverFixture(
  options: {
    limits?: Partial<ReceiverLimits>
    freeBytes?: () => Promise<number>
    verifyPassword?: (password: string, hash?: string) => Promise<boolean>
    /** Monotonic clock of the ingestion (waiting periods). */
    clock?: () => number
    replies?: Reply[]
    environment?: Record<string, string>
    dataFrom?: Record<string, string>
    createAccount?: boolean
  } = {},
) {
  const environment = {
    ...(options.dataFrom ?? tempEnvironment()),
    POSTFUCHS_SFTP_PORT: '0',
    ANTHROPIC_API_KEY: dummyKey,
    LOG_LEVEL: 'error',
    ...options.environment,
  }
  const config = loadConfig(environment)
  const fake = fakeAnthropic(...(options.replies ?? []))
  const logs: string[] = []
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      logs.push(String(chunk))
      callback()
    },
  })
  const app = buildApp(
    config,
    {
      stableMs: 60 * 60_000,
      incompletePdfMs: 60 * 60_000,
      pollIntervalMs: 5,
      tools: fakeTools(),
      ...(options.clock ? { clock: options.clock } : {}),
    },
    {
      analysis: { fetch: fake.fetch, start: false },
      logStream,
      sftp: {
        limits: options.limits,
        verifyPassword: options.verifyPassword,
      },
      ...(options.freeBytes && {
        storage: {
          // Every folder on a drive of its own with this much free.
          measure: async (directory: string) => ({
            freeBytes: await options.freeBytes!(),
            totalBytes: 100 * 1024 * 1024 * 1024,
            device: directory,
          }),
        },
      }),
    },
  )
  onTestFinished(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const api = apiClient(app)
  await api.signUp('anna', userPassword)
  if (options.createAccount !== false) {
    const created = await api.send('POST', '/api/scanner/accounts', {
      username: 'scanner',
      password: scannerPassword,
    })
    if (created.statusCode !== 201 && created.statusCode !== 409)
      throw new Error(
        `Konto nicht angelegt: ${created.statusCode} ${created.body} ${logs.join('')}`,
      )
  }
  const settings = async () =>
    scannerSettingsSchema.parse(
      (await api.send('GET', '/api/scanner')).json<unknown>(),
    )
  const port = (await settings()).port
  if (!port) throw new Error('Der Scanner-Empfang läuft nicht.')

  const { db, sqlite } = openDatabase(config.dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const rows = () => db.select().from(documents).orderBy(documents.id).all()

  return {
    app,
    api,
    config,
    environment,
    fake,
    logs,
    port,
    settings,
    rows,
    row: (id: number) =>
      db.select().from(documents).where(eq(documents.id, id)).get(),
    /** Waits until the condition holds (bounded by `waitLimit`). */
    waitFor: (check: () => void | Promise<void>) =>
      vi.waitFor(check, { interval: 5, timeout: waitLimit }),
    connect: (config: Partial<ConnectConfig> = {}) =>
      connect({
        host: '127.0.0.1',
        port,
        username: 'scanner',
        password: scannerPassword,
        ...config,
      }),
    /** Everything left in both handover folders (should be empty). */
    async handoverEntries() {
      const entries: string[] = []
      for (const directory of [config.scanDir, config.scanPrivateDir]) {
        const handover = join(directory, '.postfuchs-uebergabe')
        entries.push(...(await readdir(handover).catch(() => [])))
      }
      return entries
    },
    async ingestionProblems() {
      const response = await api.send('GET', '/api/ingestion')
      return response.json<{
        problems: {
          kind: string
          folder: string | null
          fileName: string | null
          count: number | null
        }[]
      }>().problems
    },
  }
}

export function connect(config: ConnectConfig) {
  return new Promise<Client>((resolve, reject) => {
    const client = new Client()
    client.on('ready', () => resolve(client))
    client.on('error', reject)
    // Once the server's greeting has arrived, ssh2 reports a connection that
    // closes before the login only with 'close' and also stops its ready
    // timeout, so without this the promise would never settle.
    client.on('close', () =>
      reject(new Error('The connection closed before the login finished.')),
    )
    client.connect({ readyTimeout: waitLimit, ...config })
    onTestFinished(() => {
      client.end()
    })
  })
}

export function openSftp(client: Client) {
  return new Promise<SFTPWrapper>((resolve, reject) =>
    client.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))),
  )
}

export function put(sftp: SFTPWrapper, path: string, data: Buffer) {
  return new Promise<void>((resolve, reject) =>
    sftp.writeFile(path, data, (error) => (error ? reject(error) : resolve())),
  )
}

/** The SFTP status code of a failed request (2 = no such file, 3 = denied). */
export async function statusOf(request: Promise<unknown>) {
  try {
    await request
  } catch (error) {
    return (error as { code?: unknown }).code
  }
  return 'ok'
}

export function sftpCall<T>(
  run: (
    callback: (error: Error | null | undefined, result?: T) => void,
  ) => void,
) {
  return new Promise<T | undefined>((resolve, reject) =>
    run((error, result) => (error ? reject(error) : resolve(result))),
  )
}

export function expectNoSecret(texts: string[], secrets: string[]) {
  for (const secret of secrets)
    for (const text of texts) expect(text).not.toContain(secret)
}
