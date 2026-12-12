import { expect } from '@playwright/test'
import type {
  BrowserContext,
  ConsoleMessage,
  Page,
  Request,
  Response,
  WebError,
} from '@playwright/test'

type Step = () => Promise<void>
type ResourceError = { url: string; status: number | 'failed' }

// Chromium reports failed loads here. Firefox may omit them. An application
// console.error has arguments and must still fail, even if it quotes the browser.
function matches(message: ConsoleMessage, expected: ResourceError) {
  if (
    message.location().url !== expected.url ||
    message.args().length ||
    message.worker()
  )
    return false
  if (expected.status === 'failed')
    return message.text() === 'Failed to load resource: net::ERR_FAILED'
  const status =
    /^Failed to load resource: the server responded with a status of (\d{3})(?: \([^()]*\))?$/u.exec(
      message.text(),
    )
  return status?.[1] === String(expected.status)
}

/** Observe the whole context before its first tab opens, including tabs closed during a test. */
export function watchBrowserErrors(context: BrowserContext) {
  const errors: string[] = []
  let active: { page: Page; remaining: ResourceError[] } | undefined
  function onError(error: WebError) {
    errors.push(error.error().message)
  }
  function onConsole(message: ConsoleMessage) {
    if (message.type() !== 'error') return
    if (active && message.page() === active.page) {
      const index = active.remaining.findIndex((entry) =>
        matches(message, entry),
      )
      if (index !== -1) {
        active.remaining.splice(index, 1)
        return
      }
    }
    errors.push(message.text())
  }
  context.on('weberror', onError)
  context.on('console', onConsole)

  // A browser can log before or after the response event. Keep the exception
  // open through the visible result of this step, and require the actual request.
  async function during<T>(
    page: Page,
    remaining: ResourceError[],
    step: (signal: AbortSignal) => Promise<T>,
  ) {
    if (active)
      throw new Error(
        'Zwei gleichzeitige Schritte mit erwarteten Browserfehlern.',
      )
    const controller = new AbortController()
    active = { page, remaining }
    try {
      return await step(controller.signal)
    } finally {
      active = undefined
      controller.abort()
    }
  }

  async function httpError(
    page: Page,
    method: string,
    path: string,
    status: number,
    step: (response: Promise<Response>) => Promise<void>,
  ) {
    const url = new URL(path, page.url()).href
    return during(page, [{ url, status }], async (signal) => {
      const answer = page.waitForResponse(
        (entry) => entry.url() === url && entry.request().method() === method,
        { signal },
      )
      const [response] = await Promise.all([answer, step(answer)])
      if (response.status() !== status)
        throw new Error(
          `${method} ${path} lieferte ${response.status()} statt ${status}.`,
        )
      // A PDF frame can still be loading when the surrounding letter is visible.
      await response.finished()
      return response
    })
  }

  async function aborted(
    page: Page,
    requests: [method: string, path: string][],
    step: Step,
  ) {
    const expected = requests.map(([method, path]) => ({
      method,
      url: new URL(path, page.url()).href,
      status: 'failed' as const,
    }))
    await during(page, expected, async (signal) => {
      const failures = expected.map(({ method, url }) =>
        page.waitForEvent('requestfailed', {
          predicate: (request) =>
            request.url() === url && request.method() === method,
          signal,
        }),
      )
      await Promise.all([...failures, step()])
    })
  }

  // Headers alone do not mean a fetch has finished. Track reads until the
  // body has arrived or the request fails, before going offline in a test.
  const reads = new Set<Request>()
  function startRead(request: Request) {
    if (request.method() === 'GET' && request.resourceType() === 'fetch')
      reads.add(request)
  }
  function endRead(request: Request) {
    reads.delete(request)
  }
  context.on('request', startRead)
  context.on('requestfinished', endRead)
  context.on('requestfailed', endRead)

  async function whileOffline(page: Page, step: Step) {
    await expect.poll(() => reads.size).toBe(0)
    try {
      await context.setOffline(true)
      await page.waitForFunction(() => navigator.onLine === false)
      await step()
    } finally {
      await context.setOffline(false)
    }
    await page.waitForFunction(() => navigator.onLine === true)
  }

  function stop() {
    context.off('request', startRead)
    context.off('requestfinished', endRead)
    context.off('requestfailed', endRead)
    context.off('weberror', onError)
    context.off('console', onConsole)
    return errors
  }

  return { network: { httpError, aborted, whileOffline }, stop }
}
