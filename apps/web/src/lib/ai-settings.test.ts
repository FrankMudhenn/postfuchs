import type { AiSettings } from '@postfuchs/shared'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { createAiSettingsServer } from '@/test-support/ai-settings-server'
import { aiSettingsOptions } from './ai-settings'
import {
  acceptSettings,
  aiSettingsKey,
  startSettingsRequest,
} from './ai-settings-answers'
import { writeSettings } from './ai-settings-state'

afterEach(() => {
  vi.unstubAllGlobals()
})

const initial: AiSettings = {
  revision: 4,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'brief-test-v1',
      defaultModel: 'brief-test-v1',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'WXYZ',
      keyRevision: 2,
      keyChanged: null,
    },
    openai: {
      model: 'post-test-v1',
      defaultModel: 'post-test-v1',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

// A write answer taken over right after a read, while the query cache has
// not stored what the read returned yet: storing it must not bring back the
// state the write replaced (#297).
it('keeps a write answer taken over between a read and the storing of its result', async () => {
  const server = createAiSettingsServer(initial)
  vi.stubGlobal('fetch', server.fetch)
  const client = new QueryClient()
  const writeStarted = startSettingsRequest(client)
  const writeAnswer: AiSettings = {
    ...initial,
    revision: 5,
    // Handled after the read (the stand-in server answered it as 2).
    served: { boot: 'b1', seq: 3 },
    analysis: { automatic: false, delayMinutes: 0 },
  }
  let written: { accepted: boolean } | undefined
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    // The read was just taken over: the write answer arrives right now.
    if (
      written === undefined &&
      event.type === 'updated' &&
      event.action.type === 'success' &&
      event.action.manual
    )
      written = acceptSettings(client, writeAnswer, writeStarted)
  })

  await client.fetchQuery(aiSettingsOptions(client))
  unsubscribe()
  expect(written).toEqual({ accepted: true, settings: writeAnswer })
  expect(client.getQueryData(aiSettingsKey)).toEqual(writeAnswer)
})

// A refusal carries a key or policy another tab changed: the letters, whose
// states follow both, are read again as after any write (#297).
it('reads the letters again after a refusal that carries a new state', async () => {
  const server = createAiSettingsServer({
    ...initial,
    analysisHold: { reason: 'billing', run: 42, retrying: false, revision: 0 },
  })
  vi.stubGlobal('fetch', server.fetch)
  const client = new QueryClient()
  await client.fetchQuery(aiSettingsOptions(client))
  let letterReads = 0
  // A page that shows letters keeps their query active.
  const letters = new QueryObserver(client, {
    queryKey: ['documents'],
    queryFn: () => {
      letterReads += 1
      return []
    },
  })
  const unsubscribe = letters.subscribe(() => undefined)
  await vi.waitFor(() => expect(letterReads).toBe(1))

  server.setHold({ reason: 'billing', run: 43, retrying: false, revision: 0 })
  await expect(
    writeSettings(client, '/api/settings/ai/hold/retry', {
      method: 'POST',
      body: { run: 42, revision: 0 },
    }),
  ).rejects.toThrow(
    'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
  )
  expect(client.getQueryData<AiSettings>(aiSettingsKey)?.analysisHold).toEqual({
    reason: 'billing',
    run: 43,
    retrying: false,
    revision: 0,
  })
  await vi.waitFor(() => expect(letterReads).toBe(2))
  unsubscribe()
})
