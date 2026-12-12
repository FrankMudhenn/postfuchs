import dns from 'node:dns/promises'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable, Transform } from 'node:stream'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  parseListing,
  smb2ProbeProtocol,
  smbTarget,
  type SmbTargetOptions,
} from '../src/backup/smb-target.js'
import { BackupError } from '../src/backup/target.js'
import { Secret } from '../src/config.js'
import {
  closeServer,
  listen,
  missingSmbTools,
  readSmbInvocations,
  smbClientWrapper,
  smbFixture,
  smbHost,
  unusedPort,
} from './smb-fixture.js'

const requireTools = process.env.POSTFUCHS_REQUIRE_SMB_TESTS === '1'

function targetOptions(
  nas: { port: number; username: string; password: string },
  overrides: Partial<SmbTargetOptions> = {},
): SmbTargetOptions {
  return {
    host: smbHost,
    port: nas.port,
    username: nas.username,
    password: new Secret(nas.password),
    share: 'Sicherung',
    path: '',
    encryption: 'required',
    ...overrides,
  }
}

async function openTarget(options: SmbTargetOptions) {
  const session = await smbTarget(options).open()
  onTestFinished(() => session.close())
  return session
}

const content = (text: string) => Readable.from([Buffer.from(text)])

it('uses only the D attribute to distinguish folders from files', () => {
  expect(
    parseListing([
      '  first   Dc  0  Sat Dec  5 14:51:37 2026',
      '  second   Dn  0  Sat Dec  5 14:51:37 2026',
      '  third   DHS  0  Sat Dec  5 14:51:37 2026',
      '  fourth   DA  0  Sat Dec  5 14:51:37 2026',
      '  a   A  5  Sat Dec  5 14:51:37 2026',
      '  b   N  8  Sat Dec  5 14:51:37 2026',
      '  c   Ac  3  Sat Dec  5 14:51:37 2026',
      '  d      9  Sat Dec  5 14:51:37 2026',
    ]),
  ).toEqual([
    { name: 'first', kind: 'folder' },
    { name: 'second', kind: 'folder' },
    { name: 'third', kind: 'folder' },
    { name: 'fourth', kind: 'folder' },
    { name: 'a', kind: 'file', size: 5 },
    { name: 'b', kind: 'file', size: 8 },
    { name: 'c', kind: 'file', size: 3 },
    { name: 'd', kind: 'file', size: 9 },
  ])
})

const encryptionWarning =
  "Encryption required and server doesn't support SMB3 encryption"
const treeError = 'tree connect failed: NT_STATUS_ENCRYPTION_FAILED'
const encryptionFailure = `${encryptionWarning}\n${treeError}\n`

it('chooses SMB 2.10 for the second probe only after the encryption warning and tree error', () => {
  expect(smb2ProbeProtocol(1, encryptionFailure)).toBe('SMB2_10')
  expect(smb2ProbeProtocol(0, encryptionFailure)).toBeUndefined()
  expect(smb2ProbeProtocol(1, encryptionWarning)).toBeUndefined()
  expect(smb2ProbeProtocol(1, treeError)).toBeUndefined()
  expect(
    smb2ProbeProtocol(
      1,
      `${encryptionFailure}session setup failed: NT_STATUS_LOGON_FAILURE\n`,
    ),
  ).toBeUndefined()
})

describe.skipIf(missingSmbTools.length > 0 && !requireTools)(
  'real SMB target',
  () => {
    beforeAll(() => {
      if (missingSmbTools.length > 0)
        throw new Error(
          `Missing SMB test programs: ${missingSmbTools.join(', ')}`,
        )
    })

    it('implements the file and folder contract inside a folder with spaces', async () => {
      const nas = await smbFixture()
      const root = join(nas.share, 'Post Fuchs', 'sicherung')
      await mkdir(root, { recursive: true })
      const session = await openTarget(
        targetOptions(nas, { path: '/Post Fuchs/sicherung' }),
      )

      expect(await session.list('fehlt')).toBeUndefined()
      expect(await session.list('fehlt/unterordner')).toBeUndefined()
      await session.makeFolder('stand')
      await session.makeFolder('stand')
      expect(await session.list('stand')).toEqual([])
      await session.makeFolder('stand/leer')
      await writeFile(join(root, 'stand', 'a b.txt'), 'x')

      expect(
        await session.writeFile(
          'stand/brief.txt',
          '.tmp-brief',
          content('first'),
        ),
      ).toBe(5)
      expect(await readFile(join(root, 'stand', 'brief.txt'), 'utf8')).toBe(
        'first',
      )
      expect(
        await session.writeFile(
          'stand/brief.txt',
          '.tmp-neu',
          content('second'),
        ),
      ).toBe(6)
      expect(await readFile(join(root, 'stand', 'brief.txt'), 'utf8')).toBe(
        'second',
      )
      expect(
        await session.replaceFile(
          'stand/brief.txt',
          '.tmp-replace',
          content('abc'),
        ),
      ).toBe(true)
      expect(await readFile(join(root, 'stand', 'brief.txt'), 'utf8')).toBe(
        'abc',
      )
      expect(await session.list('stand')).toEqual(
        expect.arrayContaining([
          { name: 'a b.txt', kind: 'file', size: 1 },
          { name: 'brief.txt', kind: 'file', size: 3 },
          { name: 'leer', kind: 'folder' },
        ]),
      )
      expect(await session.list('stand')).toHaveLength(3)
      expect(await session.fileSize('stand/brief.txt')).toBe(3)
      expect(await session.fileSize('stand/fehlt.txt')).toBeUndefined()
      expect(await session.fileSize('stand/leer')).toBeUndefined()
      expect(await session.checksum('stand/brief.txt', 3)).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      )
      await expect(
        session.checksum('stand/brief.txt', 2),
      ).rejects.toMatchObject({ kind: 'failed' })
      await expect(
        session.checksum('stand/brief.txt', 4),
      ).rejects.toMatchObject({ kind: 'failed' })
      expect(await session.readFile('stand/brief.txt', 3)).toEqual(
        Buffer.from('abc'),
      )
      await expect(
        session.readFile('stand/brief.txt', 2),
      ).rejects.toMatchObject({ kind: 'failed' })
      await expect(session.list('stand/brief.txt')).rejects.toMatchObject({
        kind: 'target-missing',
      })
      await expect(session.makeFolder('stand/brief.txt')).rejects.toMatchObject(
        { kind: 'target-missing' },
      )
      await expect(
        session.replaceFile('stand/fehlt.txt', '.tmp-fehlt', content('abc')),
      ).rejects.toMatchObject({ kind: 'target-missing' })
      await expect(
        session.writeFile('stand/leer', '.tmp-ordner', content('abc')),
      ).rejects.toMatchObject({ kind: 'target-missing' })
      await expect(
        session.rename('stand/brief.txt', 'stand/leer'),
      ).rejects.toMatchObject({ kind: 'failed' })
      await session.writeFile(
        'stand/weiter.txt',
        '.tmp-weiter',
        content('other'),
      )
      await expect(
        session.rename('stand/brief.txt', 'stand/weiter.txt'),
      ).rejects.toMatchObject({ kind: 'failed' })
      expect(await readFile(join(root, 'stand', 'weiter.txt'), 'utf8')).toBe(
        'other',
      )
      await session.rename('stand/brief.txt', 'stand/kopie.txt')
      await expect(session.removeFolder('stand')).rejects.toMatchObject({
        kind: 'failed',
      })

      await session.removeFile('stand/kopie.txt')
      await session.removeFile('stand/kopie.txt')
      await session.removeFile('stand/weiter.txt')
      await session.removeFolder('stand/leer')
      await session.removeFolder('stand/leer')
      expect(await readdir(join(root, 'stand'))).toEqual(['a b.txt'])
    })

    it('streams a file larger than the pipe buffer', async () => {
      const nas = await smbFixture()
      const session = await openTarget(targetOptions(nas))
      const bytes = Buffer.alloc(3_000_000, 0x71)
      expect(
        await session.writeFile(
          'gross.pdf',
          '.tmp-gross',
          Readable.from([bytes]),
        ),
      ).toBe(3_000_000)
      expect(await readFile(join(nas.share, 'gross.pdf'))).toEqual(bytes)
      expect(await session.readFile('gross.pdf', 3_000_000)).toEqual(bytes)
    })

    it('passes a full-disk error from the download consumer back unchanged', async () => {
      const nas = await smbFixture()
      await writeFile(join(nas.share, 'brief.txt'), 'abc')
      const session = await openTarget(targetOptions(nas))
      const diskError = Object.assign(new Error('Disk full'), {
        code: 'ENOSPC',
      })

      await expect(
        session.downloadFile('brief.txt', 3, () => {
          throw diskError
        }),
      ).rejects.toBe(diskError)
    })

    it.each([
      { title: 'with encryption disabled', encryption: 'off' as const },
      { title: 'with only SMB 2', protocol: 'SMB2_10' as const },
    ])(
      'rejects a server $title when encryption is required',
      async (settings) => {
        const nas = await smbFixture(settings)
        const { script, log } = await smbClientWrapper(nas.directory)
        await expect(
          smbTarget(targetOptions(nas, { smbclientPath: script })).open(),
        ).rejects.toMatchObject({ kind: 'encryption-unavailable' })
        expect(await readdir(nas.share)).toEqual([])
        const invocations = await readSmbInvocations(log)
        expect(invocations.map(({ command }) => command)).toEqual(['pwd'])
        expect(invocations[0]?.args).toContain(
          '--option=client smb encrypt=required',
        )
      },
    )

    it.each([
      { title: 'with encryption disabled', encryption: 'off' as const },
      { title: 'with only SMB 2', protocol: 'SMB2_10' as const },
    ])(
      'uses signing on every call $title when unencrypted transfers are allowed',
      async (settings) => {
        const nas = await smbFixture(settings)
        const { script, log } = await smbClientWrapper(nas.directory)
        const session = await openTarget(
          targetOptions(nas, {
            encryption: 'allow-unencrypted',
            smbclientPath: script,
          }),
        )
        expect(
          await session.writeFile('brief.txt', '.tmp-brief', content('abc')),
        ).toBe(3)
        expect(await readFile(join(nas.share, 'brief.txt'), 'utf8')).toBe('abc')
        expect(await session.readFile('brief.txt', 3)).toEqual(
          Buffer.from('abc'),
        )
        const invocations = await readSmbInvocations(log)
        expect(invocations[0]?.command).toBe('pwd')
        for (const { args } of invocations) {
          expect(args).toContain('--option=client signing=required')
          expect(args).toContain('--option=client min protocol=SMB2_02')
        }
      },
    )

    it('retries pwd with SMB 2.10 after the reported SMB 3 probe failure', async () => {
      const nas = await smbFixture({ protocol: 'SMB2_10' })
      const { script, log } = await smbClientWrapper(nas.directory, {
        smb3ProbeError: encryptionFailure,
      })
      await openTarget(
        targetOptions(nas, {
          encryption: 'allow-unencrypted',
          smbclientPath: script,
        }),
      )

      const invocations = await readSmbInvocations(log)
      expect(invocations.map(({ command }) => command)).toEqual(['pwd', 'pwd'])
      expect(invocations[0]?.args).toContain(
        '--option=client max protocol=SMB3',
      )
      expect(invocations[1]?.args).toContain(
        '--option=client max protocol=SMB2_10',
      )
    })

    it('never sends a file to a server that only speaks SMB 1', async () => {
      const nas = await smbFixture({ protocol: 'NT1' })
      for (const encryption of ['required', 'allow-unencrypted'] as const) {
        await expect(
          (async () => {
            const session = await openTarget(targetOptions(nas, { encryption }))
            await session.writeFile('brief.txt', '.tmp-brief', content('abc'))
          })(),
        ).rejects.toMatchObject({ kind: 'negotiation-failed' })
        expect(await readdir(nas.share)).toEqual([])
      }
    })

    it('reports a rejected login', async () => {
      const nas = await smbFixture()
      await expect(
        smbTarget(
          targetOptions(nas, {
            password: new Secret('Erfundenes-Falsches-Passwort'),
          }),
        ).open(),
      ).rejects.toMatchObject({ kind: 'login-failed' })
    })

    it('reports a missing share', async () => {
      const nas = await smbFixture()
      await expect(
        smbTarget(targetOptions(nas, { share: 'Fehlt' })).open(),
      ).rejects.toMatchObject({
        kind: 'share-missing',
      })
    })

    it('reports a missing starting folder', async () => {
      const nas = await smbFixture()
      await expect(
        smbTarget(targetOptions(nas, { path: 'Fehlender Ordner' })).open(),
      ).rejects.toMatchObject({
        kind: 'target-missing',
      })
    })

    it('reports an unknown user as a login failure when Samba maps bad users to guest', async () => {
      const nas = await smbFixture({ mapBadUserToGuest: true })
      await expect(
        smbTarget(targetOptions(nas, { username: 'unbekannt' })).open(),
      ).rejects.toMatchObject({ kind: 'login-failed' })
    })

    it('reports a read-only share', async () => {
      const nas = await smbFixture()
      const session = await openTarget(targetOptions(nas, { share: 'Lesen' }))
      await expect(
        session.writeFile('brief.txt', '.tmp-brief', content('abc')),
      ).rejects.toMatchObject({
        kind: 'target-not-writable',
      })
      expect(await readdir(nas.readOnly)).toEqual([])
    })

    it('reports a connection refused by an unused port', async () => {
      const port = await unusedPort()
      await expect(
        smbTarget(
          targetOptions({
            port,
            username: 'sicherung',
            password: 'Erfundenes-SMB-Passwort-7',
          }),
        ).open(),
      ).rejects.toMatchObject({ kind: 'unreachable' })
    })

    it('times out a server that accepts the connection without replying', async () => {
      const sockets = new Set<Socket>()
      const server = createServer((socket) => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
      })
      const port = await listen(server)
      onTestFinished(async () => {
        for (const socket of sockets) socket.destroy()
        await closeServer(server)
      })
      const start = performance.now()
      await expect(
        smbTarget(
          targetOptions(
            {
              port,
              username: 'sicherung',
              password: 'Erfundenes-SMB-Passwort-7',
            },
            { operationMs: 1500 },
          ),
        ).open(),
      ).rejects.toMatchObject({ kind: 'timeout' })
      expect(performance.now() - start).toBeLessThan(10_000)
    })

    it('rejects an address outside the home network before starting smbclient', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'postfuchs-smb-wrapper-'))
      onTestFinished(() => rm(directory, { recursive: true, force: true }))
      const { script, log } = await smbClientWrapper(directory)
      const options = targetOptions(
        {
          port: 445,
          username: 'sicherung',
          password: 'Erfundenes-SMB-Passwort-7',
        },
        { host: '192.0.2.10', smbclientPath: script },
      )
      await expect(smbTarget(options).open()).rejects.toMatchObject({
        kind: 'not-home-network',
      })
      expect(existsSync(log)).toBe(false)
    })

    it('reports an unresolvable NAS name as unreachable', async () => {
      const nas = await smbFixture()
      const { script, log } = await smbClientWrapper(nas.directory)
      await expect(
        smbTarget(
          targetOptions(nas, { host: 'nas.invalid', smbclientPath: script }),
        ).open(),
      ).rejects.toMatchObject({ kind: 'unreachable' })
      expect(existsSync(log)).toBe(false)
    })

    it('passes only the resolved NAS address to smbclient', async ({
      skip,
    }) => {
      const previousOrder = dns.getDefaultResultOrder()
      dns.setDefaultResultOrder('ipv4first')
      onTestFinished(() => dns.setDefaultResultOrder(previousOrder))
      const addresses = await dns
        .lookup('localhost', { all: true })
        .catch(() => [])
      if (addresses[0]?.address !== '127.0.0.1')
        skip(
          'localhost does not resolve first to the Samba fixture at 127.0.0.1',
        )

      const nas = await smbFixture()
      const { script, log } = await smbClientWrapper(nas.directory)
      await openTarget(
        targetOptions(nas, { host: 'localhost', smbclientPath: script }),
      )
      const [invocation] = await readSmbInvocations(log)
      expect(invocation?.args[0]).toBe('//127.0.0.1/Sicherung')
      expect(invocation?.args).toContain('-I')
      expect(invocation?.args[invocation.args.indexOf('-I') + 1]).toBe(
        '127.0.0.1',
      )
      expect(invocation?.args.join(' ')).not.toContain('localhost')
    })

    it('passes the password through a descriptor outside argv and the environment', async () => {
      const nas = await smbFixture()
      const { script, log } = await smbClientWrapper(nas.directory)
      const session = await openTarget(
        targetOptions(nas, { smbclientPath: script }),
      )
      expect(await session.list('fehlt')).toBeUndefined()
      expect(
        await session.writeFile('brief.txt', '.tmp-brief', content('abc')),
      ).toBe(3)
      expect((await session.readFile('brief.txt', 3)).toString()).toBe('abc')
      const invocations = await readSmbInvocations(log)
      expect(invocations.map(({ command }) => command)).toEqual([
        'pwd',
        'ls fehlt/*',
        'put /dev/fd/4 .tmp-brief',
        'ls .tmp-brief',
        'ls brief.txt',
        'rename .tmp-brief brief.txt',
        'ls brief.txt',
        'get brief.txt -',
      ])
      for (const invocation of invocations) {
        expect(
          JSON.stringify(invocation).includes('Erfundenes-SMB-Passwort-7'),
        ).toBe(false)
        const { args, env } = invocation
        expect(args).toContain('-A')
        expect(args[args.indexOf('-A') + 1]).toBe('/dev/fd/3')
        expect(Object.keys(env).sort()).toEqual(['LC_ALL', 'PATH'])
        expect(env.LC_ALL).toBe('C')
        expect(args).toContain('--option=client smb encrypt=required')
      }
    })

    it('uses the Samba defaults for legacy authentication options', async () => {
      const nas = await smbFixture()
      const { script, log } = await smbClientWrapper(nas.directory)
      const session = await openTarget(
        targetOptions(nas, { smbclientPath: script }),
      )
      expect(await session.list('fehlt')).toBeUndefined()
      const invocation = await readFile(log, 'utf8')
      expect(invocation).not.toContain('--option=client lanman auth=')
      expect(invocation).not.toContain('--option=client plaintext auth=')
      expect(invocation).not.toContain('--option=client ntlmv2 auth=')
    })

    it('discards a temporary replacement when its upload is interrupted', async () => {
      const nas = await smbFixture()
      await writeFile(join(nas.share, 'brief.txt'), 'abc')
      const session = await openTarget(targetOptions(nas))
      const input = new PassThrough()
      const controller = new AbortController()
      const replacement = session.replaceFile(
        'brief.txt',
        '.tmp-replace',
        input,
        controller.signal,
      )
      const outcome = replacement.catch((error: unknown) => error)
      input.write(Buffer.alloc(256 * 1024, 0x71))
      try {
        await vi.waitFor(
          () => {
            expect(existsSync(join(nas.share, '.tmp-replace'))).toBe(true)
          },
          { timeout: 5_000 },
        )
      } finally {
        controller.abort()
        expect(await outcome).toMatchObject({ kind: 'interrupted' })
      }
      expect(await readdir(nas.share)).toEqual(['brief.txt'])
      expect(await readFile(join(nas.share, 'brief.txt'), 'utf8')).toBe('abc')
    })

    it('preserves the source error and removes the partial upload', async () => {
      const nas = await smbFixture()
      const session = await openTarget(
        targetOptions(nas, { operationMs: 5_000 }),
      )
      const sourceError = new BackupError('source-unreadable')
      const input = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          callback(null, chunk)
        },
        flush(callback) {
          callback(sourceError)
        },
      })
      const sourceErrors: unknown[] = []
      input.on('error', (error) => sourceErrors.push(error))
      const outcome = session
        .writeFile('brief.txt', '.tmp-brief', input)
        .catch((error: unknown) => error)
      input.write(Buffer.alloc(256 * 1024, 0x71))
      try {
        await vi.waitFor(
          () => expect(existsSync(join(nas.share, '.tmp-brief'))).toBe(true),
          { timeout: 4_000 },
        )
      } finally {
        input.end()
      }
      expect(await outcome).toMatchObject({ kind: 'source-unreadable' })
      expect(sourceErrors).toMatchObject([{ kind: 'source-unreadable' }])
      expect(await readdir(nas.share)).toEqual([])
    })
  },
)
