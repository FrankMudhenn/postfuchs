import { isIP } from 'node:net'
import {
  checkServerIdentity,
  connect,
  type ConnectionOptions,
  type PeerCertificate,
  type TLSSocket,
} from 'node:tls'
import type { BackupCertificate } from '@postfuchs/shared'
import { BackupError } from './target.js'

/**
 * Which certificate a NAS may show (#220). Either it is valid in the usual
 * way (a chain to the certificate authorities Node knows, the entered name,
 * not expired), or the household confirmed exactly its fingerprint once.
 * A confirmed fingerprint is then the only certificate accepted: PostFuchs
 * never falls back to the authorities by itself. There is no third way.
 */
export type CertificateTrust = {
  /** The name or address as entered, for the name check. */
  host: string
  /** SHA-256 fingerprint as Node writes it ("AB:CD:…"), or null. */
  pinned: string | null
  /** Only for tests: the certificate authorities instead of Node's own. */
  ca?: string[]
  /** Called with the fingerprint a NAS showed instead of the pinned one. */
  onChanged?: (fingerprint: string) => void
}

/**
 * Options for a TLS connection to the checked address. The chain is not
 * enforced by Node here, because a self-signed certificate must get as far
 * as `checkPeer`; nothing may be sent before `checkPeer` has passed.
 */
export function tlsOptions(
  trust: Pick<CertificateTrust, 'host' | 'ca'>,
  address: string,
  port: number,
): ConnectionOptions {
  return {
    host: address,
    port,
    ...(isIP(trust.host) === 0 && { servername: trust.host }),
    ...(trust.ca && { ca: trust.ca }),
    rejectUnauthorized: false,
    minVersion: 'TLSv1.2',
  }
}

function peerCertificate(socket: TLSSocket): PeerCertificate {
  const certificate = socket.getPeerCertificate()
  if (
    !certificate ||
    typeof certificate.fingerprint256 !== 'string' ||
    !certificate.raw
  )
    throw new BackupError('negotiation-failed')
  return certificate
}

/** Whether the certificate is valid without confirmation (way a). */
function validByAuthorities(
  socket: TLSSocket,
  host: string,
  certificate: PeerCertificate,
) {
  return (
    socket.authorized && checkServerIdentity(host, certificate) === undefined
  )
}

/**
 * Throws unless the NAS showed an acceptable certificate. Call it on every
 * TLS socket (also FTP data connections) after the handshake and before
 * the first byte of a request goes out.
 */
export function checkPeer(socket: TLSSocket, trust: CertificateTrust) {
  const certificate = peerCertificate(socket)
  if (trust.pinned !== null) {
    if (certificate.fingerprint256 === trust.pinned) return
    try {
      trust.onChanged?.(certificate.fingerprint256)
    } catch {
      // The connection fails as "certificate-changed" anyway.
    }
    throw new BackupError('certificate-changed')
  }
  if (!validByAuthorities(socket, trust.host, certificate))
    throw new BackupError('certificate-unconfirmed')
}

const reasons = {
  DEPTH_ZERO_SELF_SIGNED_CERT: 'self-signed',
  SELF_SIGNED_CERT_IN_CHAIN: 'self-signed',
  CERT_HAS_EXPIRED: 'expired',
  CERT_NOT_YET_VALID: 'expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'other-name',
} as const

/** What "Zertifikat vom NAS abrufen" shows. */
export function describeCertificate(
  socket: TLSSocket,
  host: string,
): BackupCertificate {
  const certificate = peerCertificate(socket)
  const validTo = new Date(certificate.valid_to)
  const trusted = validByAuthorities(socket, host, certificate)
  const code = String(socket.authorizationError ?? '')
  return {
    fingerprint: certificate.fingerprint256,
    validTo: Number.isNaN(validTo.getTime()) ? null : validTo.toISOString(),
    trusted,
    reason: trusted
      ? null
      : (reasons[code as keyof typeof reasons] ??
        (socket.authorized ? 'other-name' : 'unknown-issuer')),
  }
}

/**
 * Starts TLS on `socket` (or a new connection) and resolves only after
 * `checkPeer` passed. Nothing is written before that.
 */
export function connectChecked(
  trust: CertificateTrust,
  address: string,
  port: number,
  options: {
    socket?: import('node:net').Socket
    signal?: AbortSignal
    timeoutMs: number
  },
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = connect({
      ...tlsOptions(trust, address, port),
      ...(options.socket && { socket: options.socket }),
    })
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error === undefined) {
        socket.removeListener('error', finish)
        resolve(socket)
      } else {
        socket.destroy()
        reject(
          error instanceof BackupError
            ? error
            : new BackupError('unreachable', { cause: error }),
        )
      }
    }
    const onAbort = () => finish(new BackupError('interrupted'))
    const timer = setTimeout(
      () => finish(new BackupError('timeout')),
      options.timeoutMs,
    )
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    socket.once('error', finish)
    socket.once('secureConnect', () => {
      try {
        checkPeer(socket, trust)
        finish()
      } catch (error) {
        finish(error)
      }
    })
  })
}

/**
 * Checks a TLS socket that a library opened and may write to as soon as the
 * handshake is done: the check runs as the first listener of
 * `secureConnect` and destroys the socket before anything can be written.
 * The socket must not have finished its handshake yet.
 */
export function guardSocket(socket: TLSSocket, trust: CertificateTrust) {
  if (socket.getCipher() !== undefined && socket.getCipher() !== null) {
    checkPeer(socket, trust)
    return
  }
  // Checked before any listener hears of the handshake: a library starts
  // writing on this event, and a rejected socket must not report it at all.
  const emit = socket.emit
  socket.emit = function (
    this: TLSSocket,
    event: string | symbol,
    ...args: unknown[]
  ) {
    if (event === 'secureConnect') {
      socket.emit = emit
      try {
        checkPeer(socket, trust)
      } catch (error) {
        socket.destroy(error as Error)
        return false
      }
    }
    return emit.call(this, event, ...args)
  } as TLSSocket['emit']
}
