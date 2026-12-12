import type { Page, Route } from '@playwright/test'
import { expect, it, vi } from 'vitest'
import { fakeSettingsApi, presets } from './fake-settings-api'

async function setup() {
  let handle!: (route: Route) => Promise<void>
  const page = {
    route(path: string, handler: typeof handle) {
      if (path.includes('/settings/ai')) handle = handler
    },
  } as unknown as Page
  const saved = await fakeSettingsApi(
    page,
    {
      analysis: { automatic: false, delayMinutes: 0 },
      automaticRelease: { dueNow: 2, dueLater: 0, stamp: 'a'.repeat(64) },
      analysisHold: {
        reason: 'billing',
        run: 13,
        revision: 3,
        retrying: false,
      },
      providers: {
        ...presets,
        openai: {
          ...presets.openai,
          model: 'example-model',
          keySource: 'settings',
        },
      },
    },
    { checks: ['ok', 'model_missing'] },
  )
  const abort = vi.fn()
  async function send(method: string, path: string, body?: unknown) {
    const fulfill = vi.fn()
    await handle({
      request: () => ({
        method: () => method,
        url: () => 'https://example.test/api/settings/ai' + path,
        postDataJSON: () => body,
      }),
      fulfill,
      abort,
    } as unknown as Route)
    expect(fulfill).toHaveBeenCalledTimes(1)
    return fulfill.mock.calls[0]?.[0] as unknown
  }
  return { send, saved, abort }
}

it('uses the saved model for checks and rejects approval for the previous model', async () => {
  const { send, saved } = await setup()
  expect(await send('POST', '/keys/openai/check')).toEqual({
    json: { result: 'ok', model: 'example-model', message: 'Test response.' },
  })
  await send('PATCH', '', { models: { openai: 'different-model' } })
  expect(await send('POST', '/keys/openai/check')).toEqual({
    json: {
      result: 'model_missing',
      model: 'different-model',
      message: 'Test response.',
    },
  })
  expect(
    await send('PATCH', '/analysis', {
      automatic: true,
      ifWaiting: 'a'.repeat(64),
    }),
  ).toMatchObject({
    status: 409,
    json: {
      code: 'analysis-release-changed',
      settings: { analysis: { automatic: false } },
    },
  })
  expect(saved).toEqual([
    { check: '/api/settings/ai/keys/openai/check' },
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { openai: 'different-model' } },
    },
    { check: '/api/settings/ai/keys/openai/check' },
  ])
})

it('distinguishes an outdated page from a changed hold and saves neither request', async () => {
  const { send, saved } = await setup()
  const outdated = {
    status: 409,
    json: { code: 'outdated-page', message: expect.any(String) },
  }
  expect(await send('PUT', '')).toEqual(outdated)
  expect(await send('PUT', '/analysis')).toEqual(outdated)
  expect(await send('POST', '/hold/retry', { run: 13 })).toEqual(outdated)
  expect(
    await send('POST', '/hold/retry', { run: 13, revision: 2 }),
  ).toMatchObject({
    status: 409,
    json: {
      code: 'analysis-hold-changed',
      settings: {
        analysisHold: { run: 13, revision: 3, retrying: false },
        served: { boot: 'b1', seq: 2 },
      },
    },
  })
  expect(saved).toEqual([])
})

it.each([
  ['POST', '/models/anthropic'],
  ['GET', '/keys/openai/check'],
  ['POST', '/unknown/check'],
  ['POST', '/keys/unknown/check'],
  ['DELETE', '/analysis'],
])(
  'rejects unexpected requests such as %s %s without forwarding',
  async (method, path) => {
    const { send, saved, abort } = await setup()
    await expect(send(method, path)).rejects.toThrow(
      method + ' /api/settings/ai' + path,
    )
    expect(abort).toHaveBeenCalledOnce()
    expect(saved).toEqual([])
  },
)
