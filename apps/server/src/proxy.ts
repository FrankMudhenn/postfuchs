import proxyAddr from '@fastify/proxy-addr'
import type { FastifyInstance } from 'fastify'
import { errorBody, germanErrorMessages } from './api-errors.js'
import { isApiPath } from './auth/plugin.js'

/**
 * Operation behind a reverse proxy (#132). Only a proxy from the configured
 * list may tell PostFuchs the device address (X-Forwarded-For), the protocol
 * (X-Forwarded-Proto) and the public name (X-Forwarded-Host); from anywhere
 * else these headers count for nothing.
 */

/** Trusts the immediate peer and, walking X-Forwarded-For from the right, each listed hop. */
export type ProxyTrust = (address: string, hop: number) => boolean

/** The trust function for Fastify's trustProxy; undefined without proxies. */
export function proxyTrust(
  trustedProxies: readonly string[],
): ProxyTrust | undefined {
  return trustedProxies.length === 0
    ? undefined
    : proxyAddr.compile([...trustedProxies])
}

const forwardedHeaders = [
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
] as const

/** How long the status keeps reporting ignored headers after the last one. */
const forwardingReportMs = 24 * 60 * 60 * 1000

/** Distinct senders reported in the log; enough for a household. */
const maxReportedSenders = 16

export const httpsRequiredMessage = germanErrorMessages['https-required']

const httpsRequiredPage = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PostFuchs</title>
</head>
<body>
<p>${httpsRequiredMessage}</p>
<p>Siehst du diese Seite, obwohl die Adresse mit https beginnt, ist der Vorschalt-Dienst bei PostFuchs nicht eingetragen (POSTFUCHS_TRUSTED_PROXIES).</p>
</body>
</html>
`

/**
 * Notices X-Forwarded-* headers from senders that are not trusted (typically:
 * proxy set up, setting forgotten) and, with httpsOnly, turns away every
 * request that did not reach the trusted proxy over HTTPS. Register it before
 * the session plugin, so a turned-away request never touches a session.
 */
export function registerProxyChecks(
  app: FastifyInstance,
  {
    trust,
    httpsOnly,
    now,
  }: { trust: ProxyTrust | undefined; httpsOnly: boolean; now: () => Date },
) {
  // Requests with ignored headers since the last quiet day: one stray request
  // (or the counter-check from the documentation) must not warn for ever.
  let untrustedForwarding = 0
  let lastUntrustedAt = 0
  function currentCount() {
    if (now().getTime() - lastUntrustedAt > forwardingReportMs)
      untrustedForwarding = 0
    return untrustedForwarding
  }
  const reported = new Set<string>()

  app.addHook('onRequest', async (request, reply) => {
    const sender = request.socket.remoteAddress
    if (
      forwardedHeaders.some((name) => request.headers[name] !== undefined) &&
      !(sender !== undefined && trust?.(sender, 0) === true)
    ) {
      untrustedForwarding = Math.min(
        currentCount() + 1,
        Number.MAX_SAFE_INTEGER,
      )
      lastUntrustedAt = now().getTime()
      // Only the sender of the header, never the forwarded device address.
      const key = sender ?? 'unbekannt'
      if (!reported.has(key) && reported.size < maxReportedSenders) {
        reported.add(key)
        request.log.warn(
          { sender: key },
          'X-Forwarded-Kopfzeilen von einem Absender ignoriert, der nicht in POSTFUCHS_TRUSTED_PROXIES steht.',
        )
      }
    }

    if (!httpsOnly || request.protocol === 'https') return
    // The container's health check asks directly over HTTP; the status holds no secrets.
    if (
      request.method === 'GET' &&
      request.routeOptions.url === '/api/status'
    ) {
      // Without its cookies, so a session is neither loaded nor renewed over
      // HTTP (the renewed cookie would lose Secure). Runs before the cookie plugin.
      delete request.headers.cookie
      return
    }
    reply.code(400).header('Cache-Control', 'no-store')
    return isApiPath(request.url)
      ? reply.send(errorBody('https-required'))
      : reply.type('text/html; charset=utf-8').send(httpsRequiredPage)
  })

  return {
    /**
     * Requests with X-Forwarded-* from untrusted senders; 0 again once a day
     * has passed without one.
     */
    untrustedForwarding: currentCount,
  }
}
