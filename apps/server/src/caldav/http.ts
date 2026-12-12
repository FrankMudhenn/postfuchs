import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import type { Secret } from '../config.js'
import {
  resolveTarget,
  systemLookup,
  type AddressKind,
  type Lookup,
} from './address.js'
import { CalDavError } from './errors.js'

/** The whole request including redirects; then it counts as no answer. */
export const requestTimeoutMs = 15_000
const maxRedirects = 3
/** Answers PostFuchs does not read are cut off after this much. */
const ignoredBodyBytes = 64 * 1024

export interface CalDavAccess {
  username: string
  password: Secret
  allowHomeNetwork: boolean
}

export interface CalDavRequest {
  method: 'PROPFIND' | 'REPORT' | 'GET' | 'PUT' | 'DELETE'
  url: URL
  headers?: Record<string, string>
  body?: string
  /** Read at most this much of the answer; more is an error. 0: discard. */
  maxBytes: number
  /**
   * Follow redirects within the same server (finding the calendars). Off
   * for single entries: a write or removal happens only at the exact
   * address PostFuchs keeps track of, never at another one.
   */
  followRedirects?: boolean
  /**
   * Asked right before the request goes out (after the name lookup); throws
   * SendCancelled when it must not go any more (e.g. the letter of the
   * entry became private meanwhile).
   */
  beforeSend?: () => void
}

/** The request was not sent because `beforeSend` said no. */
export class SendCancelled extends Error {}

export interface CalDavResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
  /** Where the answer came from after redirects within the same server. */
  url: URL
}

export interface NetworkOptions {
  lookup?: Lookup
  /** Only for tests: extra trusted certificate and address kinds. */
  ca?: string
  classify?: (address: string) => AddressKind
  timeoutMs?: number
  /** Ends every request at once (PostFuchs is shutting down). */
  signal?: AbortSignal
}

const certificateCodes = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_SIGNATURE_FAILURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
])

function errorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined
}

function basicAuth(access: CalDavAccess) {
  const pair = `${access.username}:${access.password.reveal()}`
  return `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`
}

function sameOrigin(a: URL, b: URL) {
  return a.protocol === b.protocol && a.host === b.host
}

/**
 * The only way PostFuchs talks to a calendar server: one request at a time
 * to a checked address, with a time limit, a size limit on the answer, no
 * proxy from the environment, and redirects followed only within the same
 * scheme, host and port. The password goes only to that checked address.
 */
export function createCalDavHttp(options: NetworkOptions = {}) {
  const lookup = options.lookup ?? systemLookup
  const timeoutMs = options.timeoutMs ?? requestTimeoutMs

  function once(
    request: CalDavRequest,
    url: URL,
    address: { address: string; family: 4 | 6 },
    access: CalDavAccess,
    signal: AbortSignal,
  ) {
    return new Promise<Omit<CalDavResponse, 'url'>>((resolve, reject) => {
      // The connection goes to exactly the checked address; the host name
      // stays for the certificate check and the Host header.
      const pinned: LookupFunction = (_hostname, lookupOptions, callback) => {
        if (lookupOptions.all) callback(null, [address])
        else callback(null, address.address, address.family)
      }
      const body =
        request.body === undefined ? undefined : Buffer.from(request.body)
      const requestOptions: https.RequestOptions = {
        method: request.method,
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[(.*)\]$/u, '$1'),
        port: url.port === '' ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        headers: {
          ...request.headers,
          authorization: basicAuth(access),
          'user-agent': 'PostFuchs',
          ...(body && { 'content-length': String(body.length) }),
        },
        lookup: pinned,
        // A fresh connection without the global agent: no keep-alive
        // across addresses, and no proxy taken from the environment.
        agent: false,
        signal,
        ...(url.protocol === 'https:' && {
          minVersion: 'TLSv1.2' as const,
          ...(options.ca !== undefined && { ca: options.ca }),
        }),
      }
      const send = url.protocol === 'https:' ? https.request : http.request
      const outgoing = send(requestOptions, (incoming) => {
        const chunks: Buffer[] = []
        let size = 0
        const limit =
          request.maxBytes === 0 ? ignoredBodyBytes : request.maxBytes
        incoming.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > limit) {
            if (request.maxBytes === 0) {
              incoming.destroy()
              resolve({
                status: incoming.statusCode ?? 0,
                headers: incoming.headers,
                body: '',
              })
              return
            }
            incoming.destroy(new CalDavError('bad-response'))
            return
          }
          if (request.maxBytes !== 0) chunks.push(chunk)
        })
        incoming.on('end', () =>
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
        incoming.on('error', reject)
      })
      outgoing.on('error', reject)
      outgoing.end(body)
    })
  }

  function translate(error: unknown): CalDavError | SendCancelled {
    if (error instanceof CalDavError || error instanceof SendCancelled)
      return error
    const code = errorCode(error)
    if (code !== undefined && certificateCodes.has(code))
      return new CalDavError('certificate', { cause: error })
    return new CalDavError('unreachable', { cause: error })
  }

  return {
    async request(
      request: CalDavRequest,
      access: CalDavAccess,
    ): Promise<CalDavResponse> {
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = options.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout
      let url = request.url
      try {
        for (let hop = 0; ; hop++) {
          // A name lookup cannot be cancelled; the time limit still ends
          // the wait for it.
          const limitedLookup: Lookup = (host) =>
            new Promise((resolve, reject) => {
              if (signal.aborted) {
                reject(signal.reason)
                return
              }
              const abort = () => reject(signal.reason)
              signal.addEventListener('abort', abort, { once: true })
              lookup(host).then(
                (value) => {
                  signal.removeEventListener('abort', abort)
                  resolve(value)
                },
                (error: unknown) => {
                  signal.removeEventListener('abort', abort)
                  reject(error instanceof Error ? error : new Error('lookup'))
                },
              )
            })
          const address = await resolveTarget(
            url,
            {
              allowHomeNetwork: access.allowHomeNetwork,
              classify: options.classify,
            },
            limitedLookup,
          )
          request.beforeSend?.()
          const answer = await once(request, url, address, access, signal)
          const location = answer.headers.location
          if (
            [301, 302, 307, 308].includes(answer.status) &&
            location !== undefined &&
            request.followRedirects !== false
          ) {
            let next: URL
            try {
              next = new URL(location, url)
            } catch {
              throw new CalDavError('bad-response')
            }
            if (!sameOrigin(url, next) || next.username || next.password)
              throw new CalDavError('redirect-elsewhere')
            if (hop >= maxRedirects) throw new CalDavError('bad-response')
            next.hash = ''
            url = next
            continue
          }
          return { ...answer, url }
        }
      } catch (error) {
        throw translate(error)
      }
    },
  }
}

export type CalDavHttp = ReturnType<typeof createCalDavHttp>
