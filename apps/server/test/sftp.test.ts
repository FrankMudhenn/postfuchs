import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { connect as connectTcp } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Client, ConnectConfig, FileEntry } from 'ssh2'
import { expect, it, onTestFinished } from 'vitest'
import { verifyPassword } from '../src/auth/passwords.js'
import { message } from './fake-anthropic.js'
import { tempEnvironment } from './fixtures.js'
import { letters } from './letters/letters.js'
import { createTextPdf } from './letters/pdf.js'
import { newSftpTestKey } from './nas-fixture.js'
import {
  expectNoSecret,
  openSftp,
  put,
  receiverFixture,
  scannerPassword,
  sftpCall,
  statusOf,
  userPassword,
} from './sftp-fixture.js'

const letter = createTextPdf(letters.rechnung.lines)
const otherLetter = createTextPdf(['Erfundener Zweitbrief', 'Nur ein Test'])
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

// SFTP status codes (draft-ietf-secsh-filexfer-02, section 7).
const noSuchFile = 2
const permissionDenied = 3
const failure = 4

it('takes a PDF sent to "post" into the archive at once and has it analysed', async () => {
  const fixture = await receiverFixture({
    replies: [message(letters.rechnung.expected)],
  })
  const sftp = await openSftp(await fixture.connect())
  await put(sftp, 'post/Brief_000001.pdf', letter)

  // The scan folders would wait an hour for a stable file; the receiver
  // knows the upload is complete.
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      {
        source: 'scan',
        originalFileName: 'Brief_000001.pdf',
        sha256: sha256(letter),
        ocrStatus: 'complete',
        analysisStatus: 'pending',
      },
    ]),
  )
  const archived = await readFile(
    join(fixture.config.archiveDir, fixture.rows()[0]!.originalPath),
  )
  expect(archived.equals(letter)).toBe(true)

  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(1)
  expect(fixture.rows()[0]).toMatchObject({
    analysisStatus: 'complete',
    summary:
      'Die Stadtwerke bitten um Überweisung von 123,45 EUR bis zum 15. Oktober 2026.',
  })
  expect(await fixture.handoverEntries()).toEqual([])
  const account = (await fixture.settings()).accounts[0]
  expect(account?.lastFile).toMatchObject({
    fileName: 'Brief_000001.pdf',
    folder: 'post',
  })
})

it('never sends a letter from "privat" to the provider', async () => {
  const fixture = await receiverFixture({
    replies: [message(letters.rechnung.expected)],
  })
  const sftp = await openSftp(await fixture.connect())
  await put(sftp, '/privat/Brief_000002.pdf', letter)

  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      { source: 'privat', ocrStatus: 'complete', analysisStatus: 'skipped' },
    ]),
  )
  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(0)
})

it('keeps a letter private when the same file comes to "post" while it is still being sent to "privat"', async () => {
  const fixture = await receiverFixture({
    replies: [message(letters.rechnung.expected)],
  })
  const privateSftp = await openSftp(await fixture.connect())
  const handle = await sftpCall<Buffer>((done) =>
    privateSftp.open('/privat/Brief_000003.pdf', 'w', done),
  )
  if (!handle) throw new Error('Kein Verweis.')
  const half = Math.floor(letter.length / 2)
  await sftpCall((done) =>
    privateSftp.write(handle, letter, 0, half, 0, (error) => done(error)),
  )

  // The copy for "post" is complete first and is archived at once ...
  const postSftp = await openSftp(await fixture.connect())
  await put(postSftp, '/post/Brief_000003.pdf', letter)
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([{ source: 'scan' }]),
  )
  // ... but it waits for text recognition while "privat" is still receiving,
  // and the page says so.
  await fixture.waitFor(async () =>
    expect(await fixture.ingestionProblems()).toMatchObject([
      { kind: 'ocr-waiting', count: 1 },
    ]),
  )
  expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(0)

  await sftpCall((done) =>
    privateSftp.write(
      handle,
      letter,
      half,
      letter.length - half,
      half,
      (error) => done(error),
    ),
  )
  await sftpCall((done) => privateSftp.close(handle, (error) => done(error)))

  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      { source: 'privat', analysisStatus: 'skipped', ocrStatus: 'complete' },
    ]),
  )
  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(0)
})

it('refuses reading, listing other files, renaming, deleting, ".." and paths outside its folders, links, shell and commands', async () => {
  const fixture = await receiverFixture()
  // A file another way put into the scan folder must stay invisible.
  await writeFile(join(fixture.config.scanDir, 'fremd.pdf'), otherLetter)
  const client = await fixture.connect()
  const sftp = await openSftp(client)

  expect(
    await statusOf(sftpCall((done) => sftp.open('/post/fremd.pdf', 'r', done))),
  ).toBe(permissionDenied)
  expect(
    await sftpCall<FileEntry[]>((done) => sftp.readdir('/', done)).then(
      (list) => list?.map(({ filename }) => filename),
    ),
  ).toEqual(['post', 'privat'])
  expect(await sftpCall((done) => sftp.readdir('/post', done))).toEqual([])
  expect(
    await statusOf(sftpCall((done) => sftp.stat('/post/fremd.pdf', done))),
  ).toBe(noSuchFile)
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.rename('/post/fremd.pdf', '/post/anders.pdf', (error) =>
          done(error),
        ),
      ),
    ),
  ).toBe(permissionDenied)
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.unlink('/post/fremd.pdf', (error) => done(error)),
      ),
    ),
  ).toBe(permissionDenied)
  expect(
    await statusOf(
      sftpCall((done) => sftp.mkdir('/post/neu', (error) => done(error))),
    ),
  ).toBe(permissionDenied)
  for (const path of [
    '/post/../privat/a.pdf',
    '../etc/passwd',
    '/etc/passwd',
    fixture.config.scanDir + '/a.pdf',
  ]) {
    expect(
      await statusOf(sftpCall((done) => sftp.open(path, 'w', done))),
      path,
    ).toBe(permissionDenied)
  }
  expect(
    await statusOf(sftpCall((done) => sftp.realpath('/post/..', done))),
  ).toBe(permissionDenied)
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.symlink('/post/fremd.pdf', '/post/link.pdf', (error) =>
          done(error),
        ),
      ),
    ),
  ).toBe(permissionDenied)
  expect(
    await statusOf(sftpCall((done) => sftp.readlink('/post/link.pdf', done))),
  ).toBe(permissionDenied)

  // Nothing changed in the scan folder, and nothing came in.
  expect(
    (await readFile(join(fixture.config.scanDir, 'fremd.pdf'))).equals(
      otherLetter,
    ),
  ).toBe(true)
  client.end()
  await fixture.waitFor(async () => {
    const account = (await fixture.settings()).accounts[0]
    expect(account?.lastAttempt?.refused).toEqual(
      expect.arrayContaining([
        { operation: 'READ', folder: 'post' },
        { operation: 'RENAME', folder: 'post' },
        { operation: 'REMOVE', folder: 'post' },
        { operation: 'MKDIR', folder: 'post' },
        { operation: 'OPEN', folder: null },
        { operation: 'SYMLINK', folder: 'post' },
        { operation: 'READLINK', folder: 'post' },
        { operation: 'REALPATH', folder: null },
      ]),
    )
  })
  expect(fixture.rows()).toEqual([])
})

it('refuses a shell, commands and port forwarding', async () => {
  const fixture = await receiverFixture()
  const attempts = {
    EXEC: (client: Client) =>
      sftpCall((done) => client.exec('id', (error) => done(error))),
    SHELL: (client: Client) =>
      sftpCall((done) => client.shell(false, (error) => done(error))),
    TCPIP: (client: Client) =>
      sftpCall((done) =>
        client.forwardOut('127.0.0.1', 1, '127.0.0.1', fixture.port, (error) =>
          done(error),
        ),
      ),
  }
  for (const [operation, attempt] of Object.entries(attempts)) {
    const client = await fixture.connect()
    expect(await statusOf(attempt(client)), operation).not.toBe('ok')
    client.end()
    await fixture.waitFor(async () =>
      expect(
        (await fixture.settings()).accounts[0]?.lastAttempt?.refused,
      ).toEqual([{ operation, folder: null }]),
    )
  }
})

it('accepts renaming the file it has just sent within the same folder, without effect', async () => {
  const fixture = await receiverFixture()
  const sftp = await openSftp(await fixture.connect())
  await put(sftp, '/post/scan.tmp', letter)
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.rename('/post/scan.tmp', '/post/scan.pdf', (error) => done(error)),
      ),
    ),
  ).toBe('ok')
  // The name moved; the old one is gone.
  expect(
    await statusOf(sftpCall((done) => sftp.stat('/post/scan.tmp', done))),
  ).toBe(noSuchFile)
  // Never into the other folder.
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.rename('/post/scan.pdf', '/privat/scan.pdf', (error) =>
          done(error),
        ),
      ),
    ),
  ).toBe(permissionDenied)
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      { source: 'scan', originalFileName: 'scan.tmp' },
    ]),
  )
})

it('closes its side of the channel when the client is done, so the client can quit', async () => {
  const fixture = await receiverFixture()
  const client = await fixture.connect()
  const sftp = await openSftp(client)
  await put(sftp, '/post/Fertig.pdf', letter)
  // Like OpenSSH's "bye": the client ends its side and waits for the server.
  const closed = await new Promise<boolean>((resolve) => {
    sftp.on('close', () => resolve(true))
    sftp.end()
  })
  expect(closed).toBe(true)
})

it('refuses a wrong password, says so on the page and takes nothing', async () => {
  const fixture = await receiverFixture()
  await expect(
    fixture.connect({ password: 'falsch-falsch-falsch' }),
  ).rejects.toThrow()
  expect(await fixture.ingestionProblems()).toEqual([
    {
      kind: 'scanner-login-failed',
      folder: null,
      fileName: null,
      since: expect.any(String),
      count: null,
    },
  ])
  // Recorded once the server has closed the connection.
  await fixture.waitFor(async () =>
    expect((await fixture.settings()).accounts[0]?.lastAttempt?.result).toBe(
      'wrong-password',
    ),
  )
  expect(fixture.rows()).toEqual([])
})

it('refuses a disabled account even with the right password', async () => {
  const fixture = await receiverFixture()
  const id = (await fixture.settings()).accounts[0]!.id
  expect(
    (
      await fixture.api.send('PUT', `/api/scanner/accounts/${id}`, {
        disabled: true,
      })
    ).statusCode,
  ).toBe(200)
  await expect(fixture.connect()).rejects.toThrow()
  expect((await fixture.ingestionProblems()).map(({ kind }) => kind)).toEqual([
    'scanner-account-disabled',
  ])
})

it('takes nothing while no scanner account exists', async () => {
  const fixture = await receiverFixture({ createAccount: false })
  await expect(
    fixture.connect({ username: 'scanner', password: scannerPassword }),
  ).rejects.toThrow()
  await expect(
    fixture.connect({ username: 'anna', password: userPassword }),
  ).rejects.toThrow()
  expect(fixture.rows()).toEqual([])
})

it('refuses a file that is too large, removes what was received and says so', async () => {
  const fixture = await receiverFixture({ limits: { maxFileBytes: 1000 } })
  const sftp = await openSftp(await fixture.connect())
  const large = Buffer.concat([letter, Buffer.alloc(2000, 0x20)])
  expect(await statusOf(put(sftp, '/post/Gross.pdf', large))).toBe(failure)
  expect(await fixture.ingestionProblems()).toMatchObject([
    { kind: 'scanner-file-too-large', folder: 'scan', fileName: 'Gross.pdf' },
  ])
  await fixture.waitFor(async () =>
    expect(await fixture.handoverEntries()).toEqual([]),
  )
  expect(fixture.rows()).toEqual([])
})

it('refuses a file that is neither a PDF nor a photo', async () => {
  const fixture = await receiverFixture()
  const sftp = await openSftp(await fixture.connect())
  expect(
    await statusOf(
      put(sftp, '/post/notiz.pdf', Buffer.from('Nur Text, kein PDF')),
    ),
  ).toBe(failure)
  expect(await fixture.ingestionProblems()).toMatchObject([
    { kind: 'scanner-file-unsupported', folder: 'scan', fileName: 'notiz.pdf' },
  ])
  expect(await fixture.handoverEntries()).toEqual([])
  expect(fixture.rows()).toEqual([])
})

it('cleans up an upload cut off by a lost connection and says so', async () => {
  const fixture = await receiverFixture()
  const client = await fixture.connect()
  const sftp = await openSftp(client)
  const handle = await sftpCall<Buffer>((done) =>
    sftp.open('/post/Abbruch.pdf', 'w', done),
  )
  if (!handle) throw new Error('Kein Verweis.')
  await sftpCall((done) =>
    sftp.write(handle, letter, 0, 100, 0, (error) => done(error)),
  )
  client.destroy()
  await fixture.waitFor(async () =>
    expect(await fixture.ingestionProblems()).toMatchObject([
      {
        kind: 'scanner-upload-aborted',
        folder: 'scan',
        fileName: 'Abbruch.pdf',
      },
    ]),
  )
  expect(await fixture.handoverEntries()).toEqual([])
  expect(fixture.rows()).toEqual([])
})

it('refuses a file while the scan folder is nearly full', async () => {
  const fixture = await receiverFixture({ freeBytes: async () => 0 })
  const sftp = await openSftp(await fixture.connect())
  expect(await statusOf(put(sftp, '/post/Voll.pdf', letter))).toBe(failure)
  expect(await fixture.ingestionProblems()).toMatchObject([
    { kind: 'scanner-disk-full', folder: 'scan', fileName: 'Voll.pdf' },
  ])
  expect(await fixture.handoverEntries()).toEqual([])
})

it('shows the fingerprint a client sees, and keeps it after a restart', async () => {
  const fixture = await receiverFixture()
  let seen: Buffer | undefined
  const client = await fixture.connect({
    hostVerifier: (key: Buffer) => {
      seen = key
      return true
    },
  })
  client.end()
  const ed25519 = (await fixture.settings()).hostKeys.find(
    ({ algorithm }) => algorithm === 'ed25519',
  )
  // The client's view, as OpenSSH defines a fingerprint.
  expect(
    `SHA256:${createHash('sha256').update(seen!).digest('base64').replace(/=+$/u, '')}`,
  ).toBe(ed25519?.fingerprint)

  // The downloaded key file, read by OpenSSH's own tool.
  const directory = mkdtempSync(join(tmpdir(), 'postfuchs-schluessel-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  for (const algorithm of ['ed25519', 'rsa'] as const) {
    const response = await fixture.api.send(
      'GET',
      `/api/scanner/keys/${algorithm}`,
    )
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="postfuchs-${algorithm}.pub"`,
    )
    const file = join(directory, `${algorithm}.pub`)
    writeFileSync(file, response.body)
    const printed = execFileSync(
      'ssh-keygen',
      ['-l', '-E', 'sha256', '-f', file],
      {
        encoding: 'utf8',
      },
    )
    const key = (await fixture.settings()).hostKeys.find(
      (entry) => entry.algorithm === algorithm,
    )
    expect(printed).toContain(key?.fingerprint)
    expect(printed).toMatch(
      algorithm === 'rsa' ? /^3072 .*\(RSA\)$/mu : /^256 .*\(ED25519\)$/mu,
    )
  }

  const before = (await fixture.settings()).hostKeys
  await fixture.app.close()
  const restarted = await receiverFixture({
    dataFrom: fixture.environment,
    createAccount: false,
  })
  expect((await restarted.settings()).hostKeys).toEqual(before)
})

it('keeps passwords, keys and file names out of logs and answers', async () => {
  const fixture = await receiverFixture({
    environment: { LOG_LEVEL: 'trace' },
    limits: { maxFileBytes: 1000 },
  })
  const sftp = await openSftp(await fixture.connect())
  await put(sftp, '/post/Geheimname_Muster.pdf', otherLetter)
  await statusOf(
    put(sftp, '/post/Zu_gross_Muster.pdf', Buffer.alloc(2000, 0x25)),
  )
  await expect(
    fixture.connect({ password: 'Falsches-Muster-99' }),
  ).rejects.toThrow()
  const settings = await fixture.api.send('GET', '/api/scanner')
  const privateKeys = [
    await readFile(join(fixture.config.dataDir, 'sftp-host-ed25519'), 'utf8'),
    await readFile(join(fixture.config.dataDir, 'sftp-host-rsa'), 'utf8'),
  ].map((key) => key.split('\n')[2]!)
  expect(privateKeys.every((line) => line.length > 20)).toBe(true)
  expectNoSecret(
    [...fixture.logs, settings.body],
    [scannerPassword, 'Falsches-Muster-99', ...privateKeys],
  )
  expectNoSecret(fixture.logs, [
    'Geheimname_Muster',
    'Zu_gross_Muster',
    'Erfundener Zweitbrief',
  ])
  expect(fixture.logs.join('')).toContain('SFTP_FILE_RECEIVED')
})

it('brakes guessing: the 11th wrong password per name and address is not even checked', async () => {
  let checks = 0
  const fixture = await receiverFixture({
    verifyPassword: (password, hash) => {
      checks += 1
      return verifyPassword(password, hash)
    },
  })
  for (let attempt = 1; attempt <= 10; attempt++)
    await expect(
      fixture.connect({ password: `falsch-${attempt}-xxxxx` }),
    ).rejects.toThrow()
  expect(checks).toBe(10)
  // Now even the right password is refused, without being checked.
  await expect(fixture.connect()).rejects.toThrow()
  expect(checks).toBe(10)
  await fixture.waitFor(async () =>
    expect((await fixture.settings()).accounts[0]?.lastAttempt?.result).toBe(
      'blocked',
    ),
  )
  expect(
    (await fixture.ingestionProblems()).map(({ kind, count }) => [kind, count]),
  ).toEqual([
    ['scanner-login-failed', 10],
    ['scanner-login-blocked', null],
  ])
})

it('survives broken packets and cut connections and keeps working', async () => {
  const fixture = await receiverFixture()
  // Garbage instead of SSH.
  await new Promise<void>((resolve) => {
    const socket = connectTcp(fixture.port, '127.0.0.1', () => {
      socket.write('GET / HTTP/1.1\r\n\r\n' + 'x'.repeat(100_000))
    })
    // Read what the server sends, so its closing arrives.
    socket.resume()
    socket.on('error', () => undefined)
    socket.on('close', () => resolve())
  })
  // A connection cut in the middle of the key exchange.
  await new Promise<void>((resolve) => {
    const socket = connectTcp(fixture.port, '127.0.0.1', () => {
      socket.write('SSH-2.0-Kaputt\r\n')
      socket.write(Buffer.from([0, 0, 1, 0, 5, 20, 1, 2, 3]))
      socket.destroy()
      resolve()
    })
    socket.on('error', () => undefined)
  })
  // A malformed SFTP packet inside a valid session.
  const client = await fixture.connect()
  const channel = await sftpCall<NodeJS.ReadWriteStream>((done) =>
    client.subsys('sftp', done as never),
  )
  await new Promise<void>((resolve) => {
    // Read the answers, so the end of the channel arrives.
    channel?.resume()
    channel?.on('close', () => resolve())
    channel?.on('error', () => resolve())
    // INIT, then an OPEN whose fields run past the packet's end.
    channel?.write(Buffer.from([0, 0, 0, 5, 1, 0, 0, 0, 3]))
    channel?.write(
      Buffer.from([0, 0, 0, 9, 3, 0, 0, 0, 1, 0xff, 0xff, 0xff, 0xff]),
    )
  })
  client.end()

  const sftp = await openSftp(await fixture.connect())
  await put(sftp, '/post/Danach.pdf', letter)
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'Danach.pdf' }]),
  )
})

it('limits connections per address and closes one that does not sign in', async () => {
  const fixture = await receiverFixture({
    limits: { maxConnectionsPerAddress: 1, loginTimeoutMs: 200 },
  })
  const first = connectTcp(fixture.port, '127.0.0.1')
  first.on('error', () => undefined)
  const greeting = await new Promise<string>((resolve) =>
    first.once('data', (data: Buffer) => resolve(data.toString('latin1'))),
  )
  expect(greeting).toMatch(/^SSH-2\.0-PostFuchs\r\n/u)
  const second = await new Promise<{ data: number }>((resolve) => {
    const socket = connectTcp(fixture.port, '127.0.0.1')
    let data = 0
    socket.on('data', (chunk: Buffer) => (data += chunk.length))
    socket.on('error', () => undefined)
    socket.on('close', () => resolve({ data }))
  })
  expect(second.data).toBe(0)
  // The first one never signs in and is closed after the login time.
  await new Promise<void>((resolve) => first.on('close', () => resolve()))
})

it('offers the older methods only when the household turns them on, and shows what a client offered', async () => {
  const fixture = await receiverFixture()
  const oldScanner: Partial<ConnectConfig> = {
    algorithms: {
      kex: ['diffie-hellman-group14-sha1'],
      serverHostKey: ['ssh-rsa'],
    },
  }
  await expect(fixture.connect(oldScanner)).rejects.toThrow()
  expect((await fixture.settings()).lastHandshake).toMatchObject({
    failedStage: 'kex',
    offered: { kex: expect.arrayContaining(['diffie-hellman-group14-sha1']) },
    agreed: null,
  })
  expect((await fixture.ingestionProblems()).map(({ kind }) => kind)).toEqual([
    'scanner-negotiation-failed',
  ])

  // A current key exchange, but only the RSA key signed with SHA-1.
  await expect(
    fixture.connect({ algorithms: { serverHostKey: ['ssh-rsa'] } }),
  ).rejects.toThrow()
  expect((await fixture.settings()).lastHandshake).toMatchObject({
    failedStage: 'host-key',
    offered: { hostKey: ['ssh-rsa'] },
  })

  expect(
    (await fixture.api.send('PUT', '/api/scanner', { legacyAlgorithms: true }))
      .statusCode,
  ).toBe(200)
  // Some systems forbid SHA-1 signatures altogether (Fedora's default crypto
  // policy); the page must say so, because no setting can help there.
  const sha1Allowed = (() => {
    try {
      sign(
        'sha1',
        Buffer.from('x'),
        generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
      )
      return true
    } catch {
      return false
    }
  })()
  expect((await fixture.settings()).legacyAvailable).toBe(sha1Allowed)
  if (!sha1Allowed) return
  const sftp = await openSftp(await fixture.connect(oldScanner))
  await put(sftp, '/post/Alt.pdf', letter)
  expect((await fixture.settings()).lastHandshake).toMatchObject({
    failedStage: null,
    agreed: { kex: 'diffie-hellman-group14-sha1', hostKey: 'ssh-rsa' },
    legacy: true,
  })
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([{ originalFileName: 'Alt.pdf' }]),
  )
  // A successful login clears the earlier login problems.
  expect((await fixture.ingestionProblems()).map(({ kind }) => kind)).toEqual(
    [],
  )
})

// Taking rights away does not stop root.
it.skipIf(process.getuid?.() === 0)(
  'keeps "privat" holding text recognition until a received file is archived, not just sent, for at most ten minutes',
  async () => {
    let offset = 0
    const fixture = await receiverFixture({
      replies: [message(letters.rechnung.expected)],
      clock: () => performance.now() + offset,
    })
    const privateSftp = await openSftp(await fixture.connect())
    const handle = await sftpCall<Buffer>((done) =>
      privateSftp.open('/privat/Privat.pdf', 'w', done),
    )
    if (!handle) throw new Error('Kein Verweis.')
    await sftpCall((done) =>
      privateSftp.write(handle, otherLetter, 0, 10, 0, (error) => done(error)),
    )
    const postSftp = await openSftp(await fixture.connect())
    await put(postSftp, '/post/Normal.pdf', letter)
    await fixture.waitFor(() =>
      expect(fixture.rows()).toMatchObject([{ source: 'scan' }]),
    )
    // The private file cannot be archived for now ...
    const original = join(
      fixture.config.archiveDir,
      fixture.rows()[0]!.originalPath,
    )
    await fixture.waitFor(async () =>
      expect((await readFile(original)).equals(letter)).toBe(true),
    )
    const month = dirname(dirname(original))
    await chmod(month, 0o500)
    onTestFinished(() => chmod(month, 0o700))
    await sftpCall((done) =>
      privateSftp.write(
        handle,
        otherLetter,
        10,
        otherLetter.length - 10,
        10,
        (error) => done(error),
      ),
    )
    await sftpCall((done) => privateSftp.close(handle, (error) => done(error)))
    // ... so text recognition keeps waiting while it waits in the handover.
    await fixture.waitFor(async () =>
      expect(
        (await fixture.ingestionProblems()).map(({ kind }) => kind).sort(),
      ).toEqual(['archive-failed', 'ocr-waiting']),
    )
    expect(fixture.rows()[0]?.ocrStatus).toBe('pending')
    await fixture.app.analysisWorker.runOnce()
    expect(fixture.fake.calls).toHaveLength(0)

    // A file that still cannot be archived ten minutes later no longer holds
    // every other letter back; it stays reported as waiting.
    offset = 11 * 60_000
    await fixture.waitFor(() =>
      expect(fixture.rows()[0]?.ocrStatus).toBe('complete'),
    )
    expect(
      (await fixture.ingestionProblems()).map(({ kind }) => kind),
    ).toContain('archive-failed')
  },
)

it('does not stop when a connection drops while a file is being opened', async () => {
  const plenty = 10 * 1024 * 1024 * 1024
  let release!: () => void
  let asked!: () => void
  const checking = new Promise<void>((resolve) => (asked = resolve))
  const held = new Promise<number>(
    (resolve) => (release = () => resolve(plenty)),
  )
  let calls = 0
  const fixture = await receiverFixture({
    // Only the first check waits, until the connection is gone.
    freeBytes: () => {
      calls += 1
      if (calls > 1) return Promise.resolve(plenty)
      asked()
      return held
    },
  })
  const client = await fixture.connect()
  const sftp = await openSftp(client)
  sftp.open('/post/Weg.pdf', 'w', () => undefined)
  await checking
  client.destroy()
  await fixture.waitFor(async () =>
    expect((await fixture.settings()).accounts[0]?.lastAttempt?.result).toBe(
      'aborted',
    ),
  )
  expect(await fixture.ingestionProblems()).toMatchObject([
    { kind: 'scanner-upload-aborted', folder: 'scan', fileName: 'Weg.pdf' },
  ])
  release()
  // Still serving, and nothing was left behind.
  const again = await openSftp(await fixture.connect())
  await put(again, '/post/Danach.pdf', letter)
  await fixture.waitFor(async () =>
    expect(await fixture.handoverEntries()).toEqual([]),
  )
  expect(fixture.rows()).toMatchObject([{ originalFileName: 'Danach.pdf' }])
})

it('refuses a login when the account is locked or gets a new password while its password is being checked', async () => {
  let continueCheck!: () => void
  let checking!: () => void
  let started = new Promise<void>((resolve) => (checking = resolve))
  const fixture = await receiverFixture({
    verifyPassword: async (password, hash) => {
      checking()
      await new Promise<void>((resolve) => (continueCheck = resolve))
      return verifyPassword(password, hash)
    },
  })
  const id = (await fixture.settings()).accounts[0]!.id

  const locked = fixture.connect()
  await started
  await fixture.api.send('PUT', `/api/scanner/accounts/${id}`, {
    disabled: true,
  })
  continueCheck()
  await expect(locked).rejects.toThrow()
  await fixture.api.send('PUT', `/api/scanner/accounts/${id}`, {
    disabled: false,
  })

  started = new Promise<void>((resolve) => (checking = resolve))
  const renamed = fixture.connect()
  await started
  await fixture.api.send('PUT', `/api/scanner/accounts/${id}/password`, {
    password: 'Neues-Erfundenes-77',
  })
  continueCheck()
  await expect(renamed).rejects.toThrow()
})

it('removes what a crash left of received files when it starts', async () => {
  const environment = tempEnvironment()
  const leftovers: string[] = []
  for (const directory of [
    environment.POSTFUCHS_SCAN_DIR,
    environment.POSTFUCHS_SCAN_PRIVATE_DIR,
  ]) {
    const handover = join(directory, '.postfuchs-uebergabe')
    await mkdir(handover, { mode: 0o700 })
    await writeFile(join(handover, '.sftp-0123456789abcdef.part'), 'halb')
    const assembling = join(handover, '.sftp-fedcba9876543210.neu')
    await mkdir(assembling, { mode: 0o700 })
    await writeFile(join(assembling, 'datei'), letter)
    await writeFile(join(assembling, 'info.json'), '{}')
    leftovers.push(handover)
  }
  const fixture = await receiverFixture({ dataFrom: environment })
  expect(await fixture.handoverEntries()).toEqual([])
  expect(fixture.rows()).toEqual([])
})

it('refuses writing out of order and reports the upload as aborted', async () => {
  const fixture = await receiverFixture()
  const sftp = await openSftp(await fixture.connect())
  const handle = await sftpCall<Buffer>((done) =>
    sftp.open('/post/Luecke.pdf', 'w', done),
  )
  if (!handle) throw new Error('Kein Verweis.')
  expect(
    await statusOf(
      sftpCall((done) =>
        sftp.write(handle, letter, 0, 50, 100, (error) => done(error)),
      ),
    ),
  ).toBe(failure)
  expect(
    await statusOf(
      sftpCall((done) => sftp.close(handle, (error) => done(error))),
    ),
  ).toBe(failure)
  expect(await fixture.ingestionProblems()).toMatchObject([
    { kind: 'scanner-upload-aborted', folder: 'scan', fileName: 'Luecke.pdf' },
  ])
  expect(await fixture.handoverEntries()).toEqual([])
})

it('takes at most the allowed number of files per connection', async () => {
  const fixture = await receiverFixture({
    limits: { maxFilesPerConnection: 1 },
  })
  const sftp = await openSftp(await fixture.connect())
  await put(sftp, '/post/Eins.pdf', letter)
  expect(await statusOf(put(sftp, '/post/Zwei.pdf', otherLetter))).toBe(failure)
})

it('ends a connection after the longest allowed time', async () => {
  const fixture = await receiverFixture({ limits: { maxConnectionMs: 3000 } })
  const client = await fixture.connect()
  const closed = await new Promise<boolean>((resolve) =>
    client.on('close', () => resolve(true)),
  )
  expect(closed).toBe(true)
  await fixture.waitFor(async () =>
    expect((await fixture.settings()).accounts[0]?.lastAttempt?.result).toBe(
      'timeout',
    ),
  )
})

it('shows at the account when a scanner tries to sign in with a key instead of the password', async () => {
  const fixture = await receiverFixture()
  // A local key parsing error would never reach the receiver.
  await expect(
    fixture.connect({ password: undefined, privateKey: newSftpTestKey() }),
  ).rejects.toMatchObject({ level: 'client-authentication' })
  await fixture.waitFor(async () =>
    expect((await fixture.settings()).accounts[0]?.lastAttempt).toMatchObject({
      result: 'aborted',
      refused: [{ operation: 'PUBLICKEY', folder: null }],
    }),
  )
})

it('keeps holding a received private file back after a restart and takes it at once', async () => {
  const environment = tempEnvironment()
  // As a crash leaves it: the same letter handed over to both folders, the
  // copy for "post" possibly taken first after the restart.
  for (const [directory, source] of [
    [environment.POSTFUCHS_SCAN_DIR, 'scan'],
    [environment.POSTFUCHS_SCAN_PRIVATE_DIR, 'privat'],
  ] as const) {
    const item = join(
      directory,
      '.postfuchs-uebergabe',
      source === 'scan'
        ? '11111111-1111-4111-8111-111111111111'
        : '22222222-2222-4222-8222-222222222222',
    )
    await mkdir(item, { recursive: true, mode: 0o700 })
    await chmod(dirname(item), 0o700)
    await writeFile(join(item, 'datei'), letter, { mode: 0o600 })
    await writeFile(
      join(item, 'info.json'),
      JSON.stringify({
        source,
        name: Buffer.from('Neustart.pdf').toString('hex'),
        received: true,
      }),
      { mode: 0o600 },
    )
  }
  const fixture = await receiverFixture({
    dataFrom: environment,
    replies: [message(letters.rechnung.expected)],
  })
  // Taken without waiting an hour for a stable file, and private.
  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      { source: 'privat', analysisStatus: 'skipped', ocrStatus: 'complete' },
    ]),
  )
  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(0)
})

it('takes a letter sent to "altbestand" as an old letter whose payment is not open', async () => {
  const fixture = await receiverFixture({
    dataFrom: tempEnvironment({ legacy: true }),
    replies: [message(letters.rechnung.expected)],
  })
  expect((await fixture.settings()).folders).toEqual([
    'post',
    'privat',
    'altbestand',
  ])
  const sftp = await openSftp(await fixture.connect())
  expect(
    await sftpCall<FileEntry[]>((done) => sftp.readdir('/', done)).then(
      (list) => list?.map(({ filename }) => filename),
    ),
  ).toEqual(['post', 'privat', 'altbestand'])
  await put(sftp, 'altbestand/Rechnung_2019.pdf', letter)

  await fixture.waitFor(() =>
    expect(fixture.rows()).toMatchObject([
      {
        source: 'scan',
        legacy: true,
        originalFileName: 'Rechnung_2019.pdf',
        ocrStatus: 'complete',
      },
    ]),
  )
  await fixture.app.analysisWorker.runOnce()
  expect(fixture.fake.calls).toHaveLength(1)

  const open = (await fixture.api.send('GET', '/api/payments')).json<{
    items: unknown[]
    summary: { openCount: number }
  }>()
  expect(open.items).toEqual([])
  expect(open.summary.openCount).toBe(0)
  expect(
    (await fixture.api.send('GET', '/api/payments?ansicht=erledigt')).json<{
      items: unknown[]
    }>().items,
  ).toMatchObject([{ status: 'altbestand', amountCents: 12345 }])
})

it('offers no "altbestand" folder while there is no scan folder for it', async () => {
  const fixture = await receiverFixture()
  expect((await fixture.settings()).folders).toEqual(['post', 'privat'])
  const sftp = await openSftp(await fixture.connect())
  expect(
    await sftpCall<FileEntry[]>((done) => sftp.readdir('/', done)).then(
      (list) => list?.map(({ filename }) => filename),
    ),
  ).toEqual(['post', 'privat'])
  expect(
    await statusOf(
      sftpCall((done) => sftp.open('/altbestand/alt.pdf', 'w', done)),
    ),
  ).toBe(permissionDenied)
  expect(fixture.rows()).toEqual([])
})
