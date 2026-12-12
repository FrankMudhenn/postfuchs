import { EventEmitter } from 'node:events'
import type { BrowserContext, Page, Request, Response } from '@playwright/test'
import { expect, it, vi } from 'vitest'
import { withCheckedContext } from './fixtures'

const url = 'https://example.org/api/payments/settle'
const conflict =
  'Failed to load resource: the server responded with a status of 409 (Conflict)'

function scenario(status = 409) {
  const events = new EventEmitter()
  const response = {
    url: () => url,
    request: () => ({ method: () => 'POST' }),
    status: () => status,
    finished: async () => null,
  } as Response
  const page = {
    url: () => 'https://example.org/zu-erledigen/1',
    waitForResponse: async (match: (response: Response) => boolean) => {
      if (!match(response)) throw new Error('No matching response')
      return response
    },
    waitForEvent: async (
      name: string,
      { predicate }: { predicate: (request: Request) => boolean },
    ) => {
      if (name !== 'requestfailed') throw new Error('Wrong event')
      const failed = [
        {
          method: () => 'PATCH',
          url: () => 'https://example.org/api/settings/ai/analysis',
        },
        {
          method: () => 'GET',
          url: () => 'https://example.org/api/settings/ai',
        },
      ] as Request[]
      const request = failed.find(predicate)
      if (!request) throw new Error('No matching request')
      return request
    },
    unrouteAll: vi.fn(),
  } as unknown as Page
  const second = { unrouteAll: vi.fn() } as unknown as Page
  const context = Object.assign(events, {
    pages: () => [page, second],
    unrouteAll: vi.fn(),
    close: vi.fn(),
  }) as unknown as BrowserContext

  function log(
    options: { page?: Page; url?: string; text?: string; args?: string[] } = {},
  ) {
    events.emit('console', {
      type: () => 'error',
      page: () => options.page ?? page,
      text: () => options.text ?? conflict,
      location: () => ({ url: options.url ?? url }),
      args: () => options.args ?? [],
      worker: () => null,
    })
  }
  function settle(step: () => Promise<void>) {
    return withCheckedContext(context, (network) =>
      network.httpError(page, 'POST', '/api/payments/settle', 409, step),
    )
  }
  return { context, page, second, events, log, settle }
}

it.each(['first', 'second'] as const)(
  'fails on an exception in the %s tab during an expected 409',
  async (tab) => {
    const { page, second, events, log, settle, context } = scenario()
    await expect(
      settle(async () => {
        log()
        events.emit('weberror', {
          page: () => (tab === 'first' ? page : second),
          error: () => new Error('uncaught exception'),
        })
      }),
    ).rejects.toThrow('uncaught exception')
    for (const owner of [page, second, context])
      expect(owner.unrouteAll).toHaveBeenCalledWith({
        behavior: 'ignoreErrors',
      })
    expect(context.close).toHaveBeenCalledOnce()
    expect(events.eventNames()).toEqual([])
  },
)

it('allows a single browser diagnostic and also a silent browser', async () => {
  const { settle, log } = scenario()
  await expect(settle(async () => log())).resolves.toBeDefined()
  await expect(scenario().settle(async () => {})).resolves.toBeDefined()
})

it('requires a real 409 even if the browser reports nothing', async () => {
  await expect(scenario(200).settle(async () => {})).rejects.toThrow(
    '200 statt 409',
  )
})

it.each([
  { text: 'application error 409' },
  {
    text: 'Failed to load resource: the server responded with a status of 403 (Forbidden)',
  },
  { args: [conflict] },
  { url: 'https://example.org/api/payments/other' },
  { url: 'https://other.example.org/api/payments/settle' },
])('rejects a foreign console error %#', async (other) => {
  const { settle, log } = scenario()
  await expect(settle(async () => log(other))).rejects.toThrow(
    'Fehler im Browser',
  )
})

it('does not extend the exception to a different tab or a duplicate error', async () => {
  const { settle, second, log } = scenario()
  await expect(settle(async () => log({ page: second }))).rejects.toThrow(
    'Fehler im Browser',
  )
  const duplicate = scenario()
  await expect(
    duplicate.settle(async () => {
      duplicate.log()
      duplicate.log()
    }),
  ).rejects.toThrow('Fehler im Browser')
})

it('removes an unused exception as soon as the step ends', async () => {
  const { context, page, log } = scenario()
  await expect(
    withCheckedContext(context, async (network) => {
      await network.httpError(
        page,
        'POST',
        '/api/payments/settle',
        409,
        async () => {},
      )
      log()
    }),
  ).rejects.toThrow('Fehler im Browser')
})

it.each([false, true])(
  'allows one aborted write and its aborted read, duplicate read: %s',
  async (duplicate) => {
    const { page, context, log } = scenario()
    const run = withCheckedContext(context, (network) =>
      network.aborted(
        page,
        [
          ['PATCH', '/api/settings/ai/analysis'],
          ['GET', '/api/settings/ai'],
        ],
        async () => {
          const text = 'Failed to load resource: net::ERR_FAILED'
          log({ text, url: 'https://example.org/api/settings/ai/analysis' })
          log({ text, url: 'https://example.org/api/settings/ai' })
          if (duplicate)
            log({ text, url: 'https://example.org/api/settings/ai' })
        },
      ),
    )
    if (duplicate) await expect(run).rejects.toThrow('Fehler im Browser')
    else await expect(run).resolves.toBeUndefined()
  },
)

it('waits for response bodies and reconnects even when the offline step throws', async () => {
  const calls: string[] = []
  const { context, page, events } = scenario()
  page.waitForFunction = vi.fn()
  context.setOffline = async (offline) => {
    calls.push(offline ? 'offline' : 'online')
  }
  const read = { method: () => 'GET', resourceType: () => 'fetch' }
  const failed = { ...read }
  await expect(
    withCheckedContext(context, async (network) => {
      events.emit('request', read)
      events.emit('request', failed)
      events.emit('response', { request: () => read })
      const step = network.whileOffline(page, async () => {
        calls.push('click')
        throw new Error('test failure')
      })
      // Allow the offline step to start if it did not actually wait.
      await new Promise<void>((resolve) => setImmediate(resolve))
      events.emit('requestfailed', failed)
      calls.push('body')
      events.emit('requestfinished', read)
      await step
    }),
  ).rejects.toThrow('test failure')
  expect(calls).toEqual(['body', 'offline', 'click', 'online'])
})
