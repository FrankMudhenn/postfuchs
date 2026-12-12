import type {
  DocumentDetail,
  DocumentListResponse,
  HistoryResponse,
  PaymentListResponse,
} from '@postfuchs/shared'
import { expect, onTestFinished } from 'vitest'
import type { Extraction } from '../src/analysis/extraction-schema.js'
import { buildApp } from '../src/app.js'
import { Secret } from '../src/config.js'
import { analysisFixture, dummyKey } from './analysis-fixture.js'
import { apiClient, shownAiSettings } from './api-client.js'
import { message } from './fake-anthropic.js'

export function taskApi(client: ReturnType<typeof apiClient>) {
  async function get<T>(path: string) {
    const response = await client.send('GET', path)
    expect(response.statusCode, response.body).toBe(200)
    return response.json<T>()
  }

  return {
    detail: (documentId: number) =>
      get<DocumentDetail>(`/api/documents/${documentId}`),
    documents: (query = '') =>
      get<DocumentListResponse>(`/api/documents${query}`),
    payments: (query = '') => get<PaymentListResponse>(`/api/payments${query}`),
    history: (documentId: number) =>
      get<HistoryResponse>(`/api/documents/${documentId}/history`),
    async createTask(body: Record<string, unknown>) {
      const response = await client.send('POST', '/api/tasks', body)
      expect(response.statusCode, response.body).toBe(201)
      return response.json<{ id: number }>().id
    },
  }
}

type WireTask = {
  kind: 'termin' | 'frist' | 'einreichen' | 'entscheiden' | 'sonstiges'
  title: string
  due_date: string
  due_time: string
  place: string
  due_date_uncertain: boolean
}

export function taskReading(
  kind: WireTask['kind'],
  title: string,
  due_date = '',
  other: Partial<
    Pick<WireTask, 'due_time' | 'place' | 'due_date_uncertain'>
  > = {},
): WireTask {
  return {
    kind,
    title,
    due_date,
    due_time: '',
    place: '',
    due_date_uncertain: false,
    ...other,
  }
}

export async function analysisTasksApp() {
  const f = analysisFixture()
  f.setTime('2026-11-23T11:00:00.000Z')
  // The app queues re-analysis through its public route. The fixture worker
  // processes the same database with a fixed clock and without a timer.
  const app = buildApp(
    { ...f.config, anthropicApiKey: new Secret(dummyKey) },
    { enabled: false },
    {
      now: () => new Date('2026-11-23T11:00:00.000Z'),
      analysis: { fetch: f.fake.fetch, start: false },
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const client = apiClient(app)
  await client.signUp('aufgaben.test', 'synthetic-task-password-104')
  const api = taskApi(client)

  async function runAnalysis(
    documentId: number,
    letter: Extraction,
    tasks: WireTask[],
    again = false,
  ) {
    f.fake.replies.push(message({ ...letter, tasks }))
    if (again) {
      const response = await client.send(
        'POST',
        `/api/documents/${documentId}/reanalyze`,
        {
          settings: await shownAiSettings(client.send),
          revision: f.shown(documentId),
        },
      )
      expect(response.statusCode, response.body).toBe(200)
    }
    expect(await f.worker.runOnce()).toBe(1)
    const detail = await api.detail(documentId)
    expect(detail.analysisStatus).toBe('complete')
    return detail.tasks
  }

  return { ...f, ...api, client, runAnalysis }
}
