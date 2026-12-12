import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { connect, createServer, type TLSSocket } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import {
  connectChecked,
  describeCertificate,
  guardSocket,
  tlsOptions,
  type CertificateTrust,
} from '../src/backup/tls-trust.js'

const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/backup-tls/${name}`, import.meta.url),
    'utf8',
  )

const ca = fixture('ca.pem')
// Fingerprints as `openssl x509 -fingerprint -sha256` printed them
// (fixtures/backup-tls/README.md).
const fingerprints = {
  gueltig:
    'E3:10:A3:47:62:60:38:BD:F7:9A:3E:F7:E3:A9:8E:10:FF:56:86:AC:C8:51:B3:F7:7A:78:57:C0:2A:4B:08:24',
  selbst:
    '04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9',
  anderes:
    '98:1E:D0:D9:6E:7B:7B:1F:81:64:FE:ED:F6:ED:98:97:1C:39:73:86:ED:E8:DA:9C:F1:76:D1:FA:9A:10:41:B3',
}

type Nas = { port: number; received: () => string; close: () => Promise<void> }
const servers: Nas[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

/** A TLS server with one of the test certificates; records what arrives. */
async function nas(
  name: 'gueltig' | 'abgelaufen' | 'selbst' | 'anderes',
): Promise<Nas> {
  let received = ''
  const sockets = new Set<TLSSocket>()
  const server = createServer(
    { cert: fixture(`${name}.pem`), key: fixture(`${name}-key.pem`) },
    (socket) => {
      sockets.add(socket)
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => {
        received += chunk
      })
      socket.on('error', () => undefined)
      socket.on('close', () => sockets.delete(socket))
    },
  )
  server.on('tlsClientError', () => undefined)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const handle: Nas = {
    port: (server.address() as AddressInfo).port,
    received: () => received,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
  servers.push(handle)
  return handle
}

function trust(overrides: Partial<CertificateTrust> = {}): CertificateTrust {
  return { host: 'nas.example', pinned: null, ca: [ca], ...overrides }
}

async function open(server: Nas, settings: CertificateTrust) {
  const socket = await connectChecked(settings, '127.0.0.1', server.port, {
    timeoutMs: 5_000,
  })
  socket.destroy()
}

describe('the certificate of the NAS', () => {
  it('accepts a certificate valid for the entered name without confirmation', async () => {
    const server = await nas('gueltig')
    await expect(open(server, trust())).resolves.toBeUndefined()
    await expect(
      open(server, trust({ host: '127.0.0.1' })),
    ).resolves.toBeUndefined()
  })

  it('refuses a valid certificate for another name', async () => {
    const server = await nas('gueltig')
    await expect(
      open(server, trust({ host: 'anderes.example' })),
    ).rejects.toMatchObject({ kind: 'certificate-unconfirmed' })
  })

  it('refuses an expired or self-signed certificate that is not confirmed', async () => {
    await expect(open(await nas('abgelaufen'), trust())).rejects.toMatchObject({
      kind: 'certificate-unconfirmed',
    })
    await expect(open(await nas('selbst'), trust())).rejects.toMatchObject({
      kind: 'certificate-unconfirmed',
    })
  })

  it('refuses a certificate of an authority Node does not know', async () => {
    const server = await nas('gueltig')
    await expect(
      open(server, { host: 'nas.example', pinned: null }),
    ).rejects.toMatchObject({ kind: 'certificate-unconfirmed' })
  })

  it('accepts exactly the confirmed fingerprint', async () => {
    const server = await nas('selbst')
    await expect(
      open(server, trust({ pinned: fingerprints.selbst })),
    ).resolves.toBeUndefined()
  })

  it('reports another certificate than the confirmed one', async () => {
    const seen: string[] = []
    const server = await nas('anderes')
    await expect(
      open(
        server,
        trust({
          pinned: fingerprints.selbst,
          onChanged: (fingerprint) => seen.push(fingerprint),
        }),
      ),
    ).rejects.toMatchObject({ kind: 'certificate-changed' })
    expect(seen).toEqual([fingerprints.anderes])
  })

  it('never falls back to the authorities once a fingerprint is confirmed', async () => {
    const server = await nas('gueltig')
    await expect(
      open(server, trust({ pinned: fingerprints.selbst })),
    ).rejects.toMatchObject({ kind: 'certificate-changed' })
  })

  it('describes what the NAS shows, for the confirmation', async () => {
    const describe = async (
      name: 'gueltig' | 'abgelaufen' | 'selbst',
      host = 'nas.example',
    ) => {
      const server = await nas(name)
      const socket = connect(
        tlsOptions(trust({ host }), '127.0.0.1', server.port),
      )
      try {
        await new Promise((resolve, reject) => {
          socket.once('secureConnect', resolve)
          socket.once('error', reject)
        })
        return describeCertificate(socket, host)
      } finally {
        socket.destroy()
      }
    }
    expect(await describe('gueltig')).toEqual({
      fingerprint: fingerprints.gueltig,
      validTo: '2046-11-30T23:16:54.000Z',
      trusted: true,
      reason: null,
    })
    expect(await describe('gueltig', 'anderes.example')).toMatchObject({
      trusted: false,
      reason: 'other-name',
    })
    expect(await describe('abgelaufen')).toMatchObject({
      validTo: '2021-01-01T00:00:00.000Z',
      trusted: false,
      reason: 'expired',
    })
    expect(await describe('selbst')).toEqual({
      fingerprint: fingerprints.selbst,
      validTo: '2046-11-30T23:16:54.000Z',
      trusted: false,
      reason: 'self-signed',
    })
  })

  it('never reports a rejected handshake to the listeners of a library', async () => {
    const handshakes = async (server: Nas, pinned: string) => {
      const socket = connect(tlsOptions(trust(), '127.0.0.1', server.port))
      guardSocket(socket, trust({ pinned }))
      let reported = 0
      // A library such as basic-ftp starts its upload on this event; on a
      // socket that is already destroyed, newer Node versions throw there.
      socket.once('secureConnect', () => (reported += 1))
      await new Promise<void>((resolve) => {
        socket.once('error', () => resolve())
        socket.once('secureConnect', () => setTimeout(resolve, 100))
      })
      socket.destroy()
      return reported
    }
    expect(await handshakes(await nas('anderes'), fingerprints.selbst)).toBe(0)
    expect(await handshakes(await nas('selbst'), fingerprints.selbst)).toBe(1)
  })

  it('sends nothing to the wrong NAS on a socket a library writes to at once', async () => {
    const write = async (server: Nas, pinned: string) => {
      const socket = connect(tlsOptions(trust(), '127.0.0.1', server.port))
      guardSocket(socket, trust({ pinned }))
      // Like a library that starts writing as soon as the handshake is done.
      socket.once('secureConnect', () => socket.write('Briefinhalt'))
      const failure = await new Promise<Error | undefined>((resolve) => {
        socket.once('error', resolve)
        socket.once('secureConnect', () =>
          setTimeout(() => resolve(undefined), 200),
        )
      })
      socket.destroy()
      await new Promise((resolve) => setTimeout(resolve, 100))
      return failure
    }
    const wrong = await nas('anderes')
    expect(await write(wrong, fingerprints.selbst)).toMatchObject({
      kind: 'certificate-changed',
    })
    expect(wrong.received()).toBe('')

    const right = await nas('selbst')
    expect(await write(right, fingerprints.selbst)).toBeUndefined()
    expect(right.received()).toBe('Briefinhalt')
  })
})
