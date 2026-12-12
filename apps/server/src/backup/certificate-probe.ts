import { addAbortListener } from 'node:events'
import type { Socket } from 'node:net'
import { connect } from 'node:tls'
import type { BackupCertificate } from '@postfuchs/shared'
import { BackupError } from './target.js'
import { describeCertificate, tlsOptions } from './tls-trust.js'

export type CertificateProbeOptions = {
  host: string
  port: number
  ca?: string[]
  timeoutMs?: number
  signal?: AbortSignal
}

export function certificateProbeSignal(options: CertificateProbeOptions) {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? 10_000)
  return options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
}

export function certificateProbeError(options: CertificateProbeOptions) {
  return new BackupError(options.signal?.aborted ? 'interrupted' : 'timeout')
}

/** Reads the certificate from a handshake without ever handing off the socket. */
export function probeCertificate(
  options: CertificateProbeOptions,
  address: string,
  signal: AbortSignal,
  existingSocket?: Socket,
): Promise<BackupCertificate> {
  if (signal.aborted) return Promise.reject(certificateProbeError(options))
  return new Promise((resolve, reject) => {
    const socket = connect({
      ...tlsOptions(options, address, options.port),
      socket: existingSocket,
    })
    const abort = addAbortListener(signal, () => {
      socket.destroy()
      reject(certificateProbeError(options))
    })
    socket.once('close', () => {
      abort[Symbol.dispose]()
      reject(new BackupError('unreachable'))
    })
    socket.once('error', () => reject(new BackupError('unreachable')))
    socket.once('secureConnect', () => {
      try {
        resolve(describeCertificate(socket, options.host))
      } catch {
        reject(new BackupError('negotiation-failed'))
      } finally {
        socket.destroy()
      }
    })
  })
}
