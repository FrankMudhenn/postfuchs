import {
  chmod,
  mkdir,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ftpTarget, type FtpTargetOptions } from '../src/backup/ftp-target.js'
import { BackupError } from '../src/backup/target.js'
import { Secret } from '../src/config.js'
import {
  ftpPassword,
  ftpTlsFixture,
  ftpUser,
  startFtpServer,
} from './ftp-fixture.js'

// From fixtures/backup-tls/README.md.
const selfSigned =
  '04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9'
const otherCertificate =
  '98:1E:D0:D9:6E:7B:7B:1F:81:64:FE:ED:F6:ED:98:97:1C:39:73:86:ED:E8:DA:9C:F1:76:D1:FA:9A:10:41:B3'

function target(port: number, overrides: Partial<FtpTargetOptions> = {}) {
  return ftpTarget({
    host: '127.0.0.1',
    port,
    encryption: 'tls',
    trust: { pinned: selfSigned },
    path: '',
    username: ftpUser,
    password: new Secret(ftpPassword),
    operationMs: 5_000,
    ...overrides,
  })
}

async function open(port: number, options?: Partial<FtpTargetOptions>) {
  const session = await target(port, options).open()
  onTestFinished(() => session.close())
  return session
}

describe('FTP backup target', () => {
  it('creates, checks, renames and removes entries on a NAS that requires TLS session reuse', async () => {
    const { port, directory, commands, dataConnections } = await startFtpServer(
      {
        certificate: 'selbst',
        requireTls: true,
      },
    )
    const base = join(directory, 'Sicherung März')
    await mkdir(base)
    await writeFile(join(base, 'behalten.txt'), 'bleibt')
    const session = await open(port, { path: 'Sicherung März' })
    expect(commands.slice(0, 9)).toEqual([
      'AUTH',
      'USER',
      'PASS',
      'PBSZ',
      'PROT',
      'TYPE',
      'STRU',
      'OPTS',
      'FEAT',
    ])
    expect(commands.at(-1)).toBe('CWD')

    await session.makeFolder('stand')
    await session.makeFolder('stand')
    await session.makeFolder('stand/objekte')
    expect(
      await session.writeFile(
        'stand/brief.pdf',
        '.tmp-brief',
        Readable.from(['a', Buffer.from('bc')]),
      ),
    ).toBe(3)
    expect(await session.list('stand')).toEqual([
      { name: 'brief.pdf', kind: 'file', size: 3 },
      { name: 'objekte', kind: 'folder' },
    ])
    expect((await readdir(join(base, 'stand'))).sort()).toEqual([
      'brief.pdf',
      'objekte',
    ])
    expect(await session.fileSize('stand/brief.pdf')).toBe(3)
    // SHA-256 of the three ASCII bytes abc.
    expect(await session.checksum('stand/brief.pdf', 3)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(await session.readFile('stand/brief.pdf', 3)).toEqual(
      Buffer.from('abc'),
    )

    await session.rename('stand', 'fertig')
    expect(await session.list('stand')).toBeUndefined()
    expect(await readFile(join(base, 'fertig', 'brief.pdf'), 'utf8')).toBe(
      'abc',
    )
    await session.removeFile('fertig/brief.pdf')
    await session.removeFile('fertig/brief.pdf')
    await session.removeFolder('fertig/objekte')
    await session.removeFolder('fertig')
    await session.removeFolder('fertig')
    expect(await readdir(directory)).toEqual(['Sicherung März'])
    expect(await readdir(base)).toEqual(['behalten.txt'])
    expect(await readFile(join(base, 'behalten.txt'), 'utf8')).toBe('bleibt')
    expect(commands).toContain('MLSD')
    expect(dataConnections.filter(({ bytes }) => bytes > 0)).toEqual([
      { bytes: 3, reused: true },
    ])
    expect(dataConnections.every(({ reused }) => reused)).toBe(true)
  })

  it('refuses to rename over an existing file on a server that would overwrite it', async () => {
    const { port, directory, commands } = await startFtpServer()
    await writeFile(join(directory, 'alt.txt'), 'alt')
    await writeFile(join(directory, 'neu.txt'), 'neu')
    const session = await open(port, { encryption: 'none' })

    await expect(session.rename('alt.txt', 'neu.txt')).rejects.toMatchObject({
      kind: 'failed',
    })
    expect(commands).not.toContain('RNFR')
    expect(commands).not.toContain('RNTO')
    expect((await readdir(directory)).sort()).toEqual(['alt.txt', 'neu.txt'])
    expect(await readFile(join(directory, 'alt.txt'), 'utf8')).toBe('alt')
    expect(await readFile(join(directory, 'neu.txt'), 'utf8')).toBe('neu')
  })

  it('reports a changed control certificate before sending credentials', async () => {
    const { port, commands } = await startFtpServer({ certificate: 'anderes' })
    const seen: string[] = []
    await expect(
      target(port, {
        trust: {
          pinned: selfSigned,
          onChanged: (fingerprint) => seen.push(fingerprint),
        },
      }).open(),
    ).rejects.toMatchObject({ kind: 'certificate-changed' })
    expect(seen).toEqual([otherCertificate])
    expect(commands).not.toContain('USER')
    expect(commands).not.toContain('PASS')
  })

  it('sends zero upload bytes to a data connection with a different certificate', async () => {
    const { port, commands, dataConnections, directory } = await startFtpServer(
      {
        certificate: 'selbst',
        dataCertificate: 'anderes',
        requireTls: true,
      },
    )
    const seen: string[] = []
    const session = await open(port, {
      trust: {
        pinned: selfSigned,
        onChanged: (fingerprint) => seen.push(fingerprint),
      },
    })
    await expect(
      session.writeFile('brief.pdf', '.tmp-brief', Readable.from(['abc'])),
    ).rejects.toMatchObject({ kind: 'certificate-changed' })
    expect(seen).toEqual([otherCertificate])
    expect(commands).toContain('STOR')
    expect(dataConnections).toEqual([{ bytes: 0, reused: false }])
    expect(await readdir(directory)).toEqual([])
  })

  it('fails before login when explicit TLS is refused', async () => {
    const { port, commands } = await startFtpServer({
      certificate: 'selbst',
      refuseAuthTls: true,
    })
    await expect(target(port).open()).rejects.toMatchObject({
      kind: 'encryption-unavailable',
    })
    expect(commands).toContain('AUTH')
    expect(commands).not.toContain('USER')
    expect(commands).not.toContain('PASS')
  })

  it('fails when the server refuses to protect the data connection', async () => {
    const { port, commands } = await startFtpServer({
      certificate: 'selbst',
      refuseProt: true,
    })
    await expect(target(port).open()).rejects.toMatchObject({
      kind: 'encryption-unavailable',
    })
    expect(commands).toContain('PROT')
    expect(commands).not.toContain('TYPE')
    expect(commands).not.toContain('EPSV')
  })

  it('uses the checked control address for PASV without active FTP', async () => {
    const { port, commands, directory } = await startFtpServer({
      disableEpsv: true,
      pasvAddress: '198.51.100.7',
    })
    const session = await open(port, { encryption: 'none' })
    expect(
      await session.writeFile(
        'brief.pdf',
        '.tmp-brief',
        Readable.from(['abc']),
      ),
    ).toBe(3)
    expect(await readFile(join(directory, 'brief.pdf'), 'utf8')).toBe('abc')
    expect(commands).toContain('EPSV')
    expect(commands).toContain('PASV')
    expect(commands).not.toContain('PORT')
    expect(commands).not.toContain('EPRT')
  })

  it('reports a sanitized login failure even if the server echoes credentials', async () => {
    const { port, commands } = await startFtpServer()
    const failure: unknown = await target(port, {
      encryption: 'none',
      password: new Secret('Falsches-Testpasswort'),
    })
      .open()
      .catch((error: unknown) => error)

    expect(commands).toContain('PASS')
    expect(failure).toBeInstanceOf(BackupError)
    expect(failure).toMatchObject({ kind: 'login-failed' })
    const error = failure as BackupError
    for (const rendered of [
      String(error),
      error.message,
      String(error.cause),
    ]) {
      expect(rendered).not.toContain('postfuchs')
      expect(rendered).not.toContain('Falsches-Testpasswort')
    }
  })

  it('writes and reads over explicitly unencrypted FTP', async () => {
    const { port, commands } = await startFtpServer()
    const session = await open(port, { encryption: 'none' })
    expect(
      await session.writeFile(
        'brief.pdf',
        '.tmp-brief',
        Readable.from(['abc']),
      ),
    ).toBe(3)
    expect(await session.readFile('brief.pdf', 3)).toEqual(Buffer.from('abc'))
    expect(commands).not.toContain('AUTH')
    expect(
      await session.replaceFile(
        'brief.pdf',
        '.tmp-neu',
        Readable.from(['xyz']),
      ),
    ).toBe(false)
    expect(await session.readFile('brief.pdf', 3)).toEqual(Buffer.from('abc'))
  })

  it('distinguishes a missing directory from an empty directory and a file', async () => {
    const { port, directory } = await startFtpServer()
    await mkdir(join(directory, 'leer'))
    await writeFile(join(directory, 'datei.txt'), 'abc')
    const session = await open(port, { encryption: 'none' })
    expect(await session.list('fehlt')).toBeUndefined()
    expect(await session.list('leer')).toEqual([])
    await expect(session.list('datei.txt')).rejects.toMatchObject({
      kind: 'target-missing',
    })
  })

  it('treats a link and names outside the backup alphabet as other entries', async () => {
    const { port, directory } = await startFtpServer()
    const base = join(directory, 'stand')
    await mkdir(base)
    await writeFile(join(base, 'fremde Datei.txt'), 'abc')
    await symlink('fremde Datei.txt', join(base, 'link'))
    const session = await open(port, { encryption: 'none' })
    expect(await session.list('stand')).toEqual([
      { name: 'fremde Datei.txt', kind: 'other' },
      { name: 'link', kind: 'other' },
    ])
  })

  it('requires confirmation of a self-signed certificate before sending USER', async () => {
    const { port, commands } = await startFtpServer({ certificate: 'selbst' })
    await expect(
      target(port, { trust: { pinned: null } }).open(),
    ).rejects.toMatchObject({
      kind: 'certificate-unconfirmed',
    })
    expect(commands).toContain('AUTH')
    expect(commands).not.toContain('USER')
    expect(commands).not.toContain('PASS')
  })

  it('accepts a trusted certificate for the configured IP on both channels', async () => {
    const { port, directory, dataConnections } = await startFtpServer({
      certificate: 'gueltig',
      requireTls: true,
    })
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    const session = await open(port, {
      trust: { pinned: null, ca: [await ftpTlsFixture('ca.pem')] },
    })
    expect(await session.readFile('brief.pdf', 3)).toEqual(Buffer.from('abc'))
    expect(dataConnections).toEqual([
      { bytes: 0, reused: true },
      { bytes: 0, reused: true },
    ])
  })

  it('reports a folder it may not create in an existing folder as not writable', async () => {
    const { port, directory } = await startFtpServer()
    await mkdir(join(directory, 'staende'))
    await chmod(join(directory, 'staende'), 0o555)
    onTestFinished(() => chmod(join(directory, 'staende'), 0o755))
    const session = await open(port, { encryption: 'none' })
    await expect(session.makeFolder('staende/neu')).rejects.toMatchObject({
      kind: 'target-not-writable',
    })
    await expect(session.makeFolder('fehlt/neu')).rejects.toMatchObject({
      kind: 'target-missing',
    })
  })

  it.each([452, 552] as const)(
    'reports reply %i to an upload as a full NAS',
    async (fullReply) => {
      const { port, directory } = await startFtpServer({
        fullReply,
        beforeUpload: () =>
          Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })),
      })
      const session = await open(port, { encryption: 'none' })
      await expect(
        session.writeFile('brief.pdf', '.tmp-brief', Readable.from(['abc'])),
      ).rejects.toMatchObject({ kind: 'target-full' })
      expect(await readdir(directory)).toEqual([])
    },
  )

  it('preserves the error thrown by the download consumer', async () => {
    const { port, directory } = await startFtpServer()
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    const session = await open(port, { encryption: 'none' })
    const failure = new Error('test consumer stopped')
    await expect(
      session.downloadFile('brief.pdf', 3, () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(await session.readFile('brief.pdf', 3)).toEqual(Buffer.from('abc'))
  })

  it('continues on a fresh, checked connection after a source fails during upload', async () => {
    const { port, directory, commands } = await startFtpServer({
      certificate: 'selbst',
      requireTls: true,
    })
    const session = await open(port)
    const failing = new Readable({
      read() {
        this.push('ab')
        this.destroy(new BackupError('source-unreadable'))
      },
    })
    await expect(
      session.writeFile('kaputt.pdf', '.tmp-kaputt', failing),
    ).rejects.toMatchObject({ kind: 'source-unreadable' })
    expect(
      await session.writeFile(
        'brief.pdf',
        '.tmp-brief',
        Readable.from(['abc']),
      ),
    ).toBe(3)
    expect(await readdir(directory)).toEqual(['brief.pdf'])
    expect(await readFile(join(directory, 'brief.pdf'), 'utf8')).toBe('abc')
    expect(commands.filter((command) => command === 'AUTH')).toHaveLength(2)
    expect(commands.filter((command) => command === 'USER')).toHaveLength(2)
  })

  it('serializes whole operations so concurrent renames cannot overwrite one another', async () => {
    const { port, directory } = await startFtpServer()
    await writeFile(join(directory, 'alt.txt'), 'alt')
    await writeFile(join(directory, 'zweites.txt'), 'zweites')
    const session = await open(port, { encryption: 'none' })
    const first = session.rename('alt.txt', 'neu.txt')
    const second = session.rename('zweites.txt', 'neu.txt')
    const rejected = expect(second).rejects.toMatchObject({ kind: 'failed' })
    await expect(first).resolves.toBeUndefined()
    await rejected
    expect(await readFile(join(directory, 'neu.txt'), 'utf8')).toBe('alt')
    expect(await readFile(join(directory, 'zweites.txt'), 'utf8')).toBe(
      'zweites',
    )
  })

  it('waits for the running operation before closing', async () => {
    const { port, directory } = await startFtpServer()
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    const session = await open(port, { encryption: 'none' })
    let closed: Promise<void> | undefined
    const download = session.downloadFile('brief.pdf', 3, () => {
      closed = session.close()
    })
    const queued = expect(session.fileSize('brief.pdf')).rejects.toMatchObject({
      kind: 'failed',
    })
    await expect(download).resolves.toBeUndefined()
    expect(closed).toBeInstanceOf(Promise)
    await closed
    await queued
  })

  it('interrupts a running operation and rejects queued work on abort', async () => {
    const { port, directory } = await startFtpServer()
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    const controller = new AbortController()
    const session = await target(port, { encryption: 'none' }).open(
      controller.signal,
    )
    onTestFinished(() => session.close())
    const download = session.downloadFile('brief.pdf', 3, () =>
      controller.abort(),
    )
    const queued = expect(session.fileSize('brief.pdf')).rejects.toMatchObject({
      kind: 'interrupted',
    })
    await expect(download).rejects.toMatchObject({ kind: 'interrupted' })
    await queued
  })
})
