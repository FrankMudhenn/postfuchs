import '@testing-library/jest-dom/vitest'
import type { FilingRule, Folder } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { filingRulesQuery } from '@/lib/filing-rules'
import { FilingRulesPage } from './filing-rules'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const house: Folder = {
  id: 7,
  name: 'Pegelhaus',
  color: 'gruen',
  aiFiling: false,
  letterCount: 2,
  position: 1,
  years: [{ year: '2026', letterCount: 2 }],
}
const cards: Folder = {
  id: 9,
  name: 'Faltkarten',
  color: 'gelb',
  aiFiling: false,
  letterCount: 0,
  position: 2,
  years: [],
}
const senderRule: FilingRule = {
  id: 13,
  condition: { senderId: 20 },
  label: 'Absender: Wombat Pegelwerk',
  kind: 'sender',
  value: 'Wombat Pegelwerk',
  folder: { id: 7, name: 'Pegelhaus', color: 'gruen' },
  enabled: true,
  letterCount: 2,
  lastFiledAt: '2026-11-03T10:00:00.000Z',
  createdAt: '2026-11-01 10:00:00',
}
const offRule: FilingRule = {
  id: 14,
  condition: { docType: 'bescheid' },
  label: 'Briefart: Bescheid',
  kind: 'documentType',
  value: 'bescheid',
  folder: { id: 9, name: 'Faltkarten', color: 'gelb' },
  enabled: false,
  letterCount: 0,
  lastFiledAt: null,
  createdAt: '2026-11-01 10:00:00',
}
const senderTitle = 'Absender: Wombat Pegelwerk → Pegelhaus'
const senderSwitch = 'Regel „Absender: Wombat Pegelwerk → Pegelhaus“ an'

function renderRules({
  initial = [],
  cached,
  folders = [house, cards],
  respond,
}: {
  initial?: FilingRule[]
  cached?: FilingRule[]
  folders?: Folder[]
  respond?: (
    method: string,
    path: string,
    setRules: (next: FilingRule[]) => void,
  ) => Response | Promise<Response> | undefined
} = {}) {
  let rules = initial
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    const response = respond?.(init?.method ?? 'GET', path, (next) => {
      rules = next
    })
    if (response) return response
    switch (path) {
      case '/api/folders':
        return Response.json({
          setUp: true,
          folders,
          unfiled: { letterCount: 0, years: [] },
          all: { letterCount: 2, years: [{ year: '2026', letterCount: 2 }] },
        })
      case '/api/filing-rules':
        if (init?.method === 'GET') return Response.json(rules)
        break
      case '/api/senders':
        return Response.json({
          items: [
            {
              id: 20,
              name: 'Wombat Pegelwerk',
              kind: null,
              aliases: [],
              documentCount: 2,
              openPaymentCount: 0,
              lastLetterDate: '2026-11-03',
              suggestionCount: 0,
            },
          ],
          suggestionCount: 0,
        })
      case '/api/contracts':
        return Response.json([
          {
            id: 30,
            category: 'versicherung',
            title: 'Otter Pegelschutz',
            provider: { id: 21, name: 'Otter Kartenwerk' },
            contractNumber: null,
            premiumCents: null,
            premiumInterval: null,
            endDate: null,
            noticePeriod: null,
            nextPremiumChange: null,
            endedOn: null,
            documentCount: 1,
            openPaymentCount: 0,
            userFields: [],
            uncertainFields: [],
          },
        ])
    }
    throw new Error(`Unexpected request: ${init?.method} ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  if (cached) {
    const { queryKey } = filingRulesQuery(client)
    client.setQueryDefaults(queryKey, { staleTime: Infinity })
    client.setQueryData(queryKey, cached)
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SaveNoticeProvider>
          <FilingRulesPage />
        </SaveNoticeProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return {
    user: userEvent.setup(),
    writes: () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method !== 'GET')
        .map(([path, init]) => [
          init?.method,
          path,
          init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
        ]),
    reads: () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === 'GET')
        .map(([path]) => path),
  }
}

it('groups rows by folder and shows filing history and disabled rules', async () => {
  renderRules({ initial: [senderRule, offRule] })
  const first = await screen.findByRole('region', { name: 'Pegelhaus' })
  const second = screen.getByRole('region', { name: 'Faltkarten' })
  expect(within(first).getByText(senderTitle)).toBeVisible()
  expect(
    within(first).getByText(
      'hat 2 Briefe abgelegt, zuletzt am 3. November 2026',
    ),
  ).toBeVisible()
  expect(
    within(first).getByRole('switch', { name: senderSwitch }),
  ).toBeChecked()
  expect(
    within(second).getByText('Briefart: Bescheid → Faltkarten'),
  ).toBeVisible()
  expect(
    within(second).getByText('hat noch keinen Brief abgelegt'),
  ).toBeVisible()
  expect(within(second).getByText('Abgeschaltet')).toBeVisible()
  expect(
    within(second).getByRole('switch', {
      name: 'Regel „Briefart: Bescheid → Faltkarten“ an',
    }),
  ).not.toBeChecked()
})

it('links to the shelf when a rule cannot be created without a folder', async () => {
  renderRules({ folders: [] })
  expect(await screen.findByRole('link', { name: 'Regal' })).toHaveAttribute(
    'href',
    '/ablage',
  )
  expect(
    screen.queryByRole('button', { name: 'Neue Regel' }),
  ).not.toBeInTheDocument()
})

it('previews a new sender rule, saves after confirmation and deletes it on undo', async () => {
  const { user, writes, reads } = renderRules({
    respond(method, path, setRules) {
      if (path.endsWith('/preview'))
        return Response.json({ letters: 2, nowUnfiled: 0, newlyFiled: 2 })
      if (method === 'POST' && path === '/api/filing-rules') {
        setRules([senderRule])
        return Response.json({ id: 13 }, { status: 201 })
      }
      if (method === 'DELETE' && path === '/api/filing-rules/13') {
        setRules([])
        return new Response(null, { status: 204 })
      }
    },
  })
  expect(
    await screen.findByText(/Wenn du einen Brief von Hand ablegst/u),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Neue Regel' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Neue Regel' }))
  expect(dialog.getByRole('radio', { name: 'Absender' })).toBeChecked()
  await dialog.findByRole('option', { name: 'Wombat Pegelwerk' })
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Absender' }),
    '20',
  )
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Ordner' }),
    '7',
  )
  await user.click(dialog.getByRole('button', { name: 'Vorschau ansehen' }))
  expect(
    await dialog.findByText('Dadurch kommen 2 Briefe in „Pegelhaus“.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { create: { condition: { senderId: 20 }, folderId: 7 } },
    ],
  ])
  await user.click(dialog.getByRole('button', { name: 'Speichern' }))
  expect(await screen.findByText(senderTitle)).toBeVisible()
  expect(screen.getByText('Regel angelegt.')).toBeVisible()
  const undo = screen.getByRole('button', { name: 'Rückgängig' })
  await waitFor(() => expect(undo).toHaveFocus())
  await user.click(undo)
  expect(await screen.findByText('Änderung rückgängig gemacht.')).toBeVisible()
  expect(screen.queryByText(senderTitle)).not.toBeInTheDocument()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { create: { condition: { senderId: 20 }, folderId: 7 } },
    ],
    ['POST', '/api/filing-rules', { condition: { senderId: 20 }, folderId: 7 }],
    ['DELETE', '/api/filing-rules/13', undefined],
  ])
  expect(reads().filter((path) => path === '/api/folders')).toHaveLength(3)
  expect(reads().filter((path) => path === '/api/filing-rules')).toHaveLength(3)
})

it('uses the chosen contract and folder when editing and restores the previous fields on undo', async () => {
  let applied = false
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(method, path, setRules) {
      if (path.endsWith('/preview'))
        return Response.json({ letters: 3, nowUnfiled: 2, newlyFiled: 1 })
      if (method === 'PATCH') {
        if (applied) setRules([senderRule])
        else
          setRules([
            {
              ...senderRule,
              condition: { contractId: 30 },
              label: 'Vertrag: Otter Pegelschutz',
              kind: 'contract',
              value: 'Otter Pegelschutz',
              folder: { id: 9, name: 'Faltkarten', color: 'gelb' },
              letterCount: 1,
            },
          ])
        applied = true
        return new Response(null, { status: 204 })
      }
    },
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Regel „Absender: Wombat Pegelwerk → Pegelhaus“ ändern',
    }),
  )
  const dialog = within(screen.getByRole('dialog', { name: 'Regel ändern' }))
  expect(dialog.getByRole('combobox', { name: 'Absender' })).toHaveValue('20')
  expect(dialog.getByRole('combobox', { name: 'Ordner' })).toHaveValue('7')
  await user.click(dialog.getByRole('radio', { name: 'Vertrag' }))
  await dialog.findByRole('option', {
    name: 'Otter Pegelschutz – Otter Kartenwerk',
  })
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Vertrag' }),
    '30',
  )
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Ordner' }),
    '9',
  )
  await user.click(dialog.getByRole('button', { name: 'Vorschau ansehen' }))
  expect(
    await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.'),
  ).toBeVisible()
  expect(
    dialog.getByText('1 Brief liegt danach in einem Ordner.'),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Speichern' }))
  expect(
    await screen.findByText('Vertrag: Otter Pegelschutz → Faltkarten'),
  ).toBeVisible()
  await user.click(await screen.findByRole('button', { name: 'Rückgängig' }))
  expect(await screen.findByText(senderTitle)).toBeVisible()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { update: { id: 13, condition: { contractId: 30 }, folderId: 9 } },
    ],
    [
      'PATCH',
      '/api/filing-rules/13',
      { condition: { contractId: 30 }, folderId: 9 },
    ],
    [
      'PATCH',
      '/api/filing-rules/13',
      { condition: { senderId: 20 }, folderId: 7 },
    ],
  ])
})

it('asks before switching off and restores the old switch state on undo', async () => {
  let enabled = true
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(method, path, setRules) {
      if (path.endsWith('/preview'))
        return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 0 })
      if (method === 'PATCH') {
        enabled = !enabled
        setRules([{ ...senderRule, enabled, letterCount: enabled ? 2 : 0 }])
        return new Response(null, { status: 204 })
      }
    },
  })
  await user.click(await screen.findByRole('switch', { name: senderSwitch }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Regel abschalten?' }),
  )
  expect(
    await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { update: { id: 13, enabled: false } },
    ],
  ])
  await user.click(dialog.getByRole('button', { name: 'Abschalten' }))
  expect(await screen.findByText('Regel abgeschaltet.')).toBeVisible()
  expect(screen.getByRole('switch', { name: senderSwitch })).not.toBeChecked()
  expect(
    screen.getByText(/Zuletzt abgelegt am 3\. November 2026/u),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  await screen.findByText('Änderung rückgängig gemacht.')
  expect(screen.getByRole('switch', { name: senderSwitch })).toBeChecked()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { update: { id: 13, enabled: false } },
    ],
    ['PATCH', '/api/filing-rules/13', { enabled: false }],
    ['PATCH', '/api/filing-rules/13', { enabled: true }],
  ])
})

it.each([
  {
    before: true,
    title: 'Regel abschalten?',
    button: 'Abschalten',
    success: 'Regel abgeschaltet.',
    patch: { enabled: false },
    undo: { enabled: true },
  },
  {
    before: false,
    title: 'Regel einschalten?',
    button: 'Einschalten',
    success: 'Regel eingeschaltet.',
    patch: { enabled: true },
    undo: { enabled: false },
  },
])(
  'uses only enabled for $button and undo from a stale tab',
  async ({ before, title, button, success, patch, undo }) => {
    const cachedRule = { ...senderRule, enabled: before }
    const movedRule: FilingRule = {
      ...cachedRule,
      folder: { id: 9, name: 'Faltkarten', color: 'gelb' },
    }
    let enabled = before
    const { user, writes } = renderRules({
      cached: [cachedRule],
      initial: [movedRule],
      respond(method, path, setRules) {
        if (path === '/api/filing-rules/preview')
          return Response.json({ letters: 0, nowUnfiled: 0, newlyFiled: 0 })
        if (method === 'PATCH' && path === '/api/filing-rules/13') {
          enabled = !enabled
          setRules([{ ...movedRule, enabled }])
          return new Response(null, { status: 204 })
        }
      },
    })

    await user.click(
      screen.getByRole('switch', {
        name: 'Regel „Absender: Wombat Pegelwerk → Pegelhaus“ an',
      }),
    )
    const dialog = within(screen.getByRole('dialog', { name: title }))
    await dialog.findByText('Es ändert sich an keinem Brief etwas.')
    await user.click(dialog.getByRole('button', { name: button }))
    await screen.findByText(success)
    await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
    await screen.findByText('Änderung rückgängig gemacht.')

    expect(writes().filter(([method]) => method === 'PATCH')).toEqual([
      ['PATCH', '/api/filing-rules/13', patch],
      ['PATCH', '/api/filing-rules/13', undo],
    ])
  },
)

it('sends one PATCH when the confirmation is clicked again during the write', async () => {
  const pending = Promise.withResolvers<Response>()
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(method, path) {
      if (path === '/api/filing-rules/preview')
        return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 0 })
      if (method === 'PATCH' && path === '/api/filing-rules/13')
        return pending.promise
    },
  })
  await user.click(await screen.findByRole('switch', { name: senderSwitch }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Regel abschalten?' }),
  )
  await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.')
  const confirm = dialog.getByRole('button', { name: 'Abschalten' })
  const patches = () => writes().filter(([method]) => method === 'PATCH')
  await user.click(confirm)
  await waitFor(() =>
    expect(patches()).toEqual([
      ['PATCH', '/api/filing-rules/13', { enabled: false }],
    ]),
  )
  await user.click(confirm)
  await act(async () => {
    pending.resolve(new Response(null, { status: 204 }))
  })
  expect(patches()).toEqual([
    ['PATCH', '/api/filing-rules/13', { enabled: false }],
  ])
})

it('shows the offline message without requesting a rule preview and allows cancelling', async () => {
  const { user, writes } = renderRules({ initial: [senderRule] })
  const toggle = await screen.findByRole('switch', { name: senderSwitch })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(toggle)
  const panel = screen.getByRole('dialog', { name: 'Regel abschalten?' })
  const dialog = within(panel)
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(writes()).toEqual([])
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(panel).not.toBeInTheDocument()
  expect(toggle).toBeEnabled()
})

it('aborts a reviewed rule change offline and unlocks the dialog', async () => {
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(_method, path) {
      if (path === '/api/filing-rules/preview')
        return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 0 })
    },
  })
  const toggle = await screen.findByRole('switch', { name: senderSwitch })
  await user.click(toggle)
  const panel = screen.getByRole('dialog', { name: 'Regel abschalten?' })
  const dialog = within(panel)
  await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.')
  const confirm = dialog.getByRole('button', { name: 'Abschalten' })
  const close = dialog.getByRole('button', { name: 'Schließen' })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(confirm)

  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { update: { id: 13, enabled: false } },
    ],
  ])
  expect(confirm).toBeEnabled()
  expect(close).toBeEnabled()
  await user.click(close)
  expect(panel).not.toBeInTheDocument()
  expect(toggle).toBeEnabled()
})

it('aborts rule undo offline without changing the saved rule', async () => {
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(method, path, setRules) {
      if (path === '/api/filing-rules/preview')
        return Response.json({ letters: 2, nowUnfiled: 2, newlyFiled: 0 })
      if (method === 'PATCH') {
        setRules([{ ...senderRule, enabled: false }])
        return new Response(null, { status: 204 })
      }
    },
  })
  const toggle = await screen.findByRole('switch', { name: senderSwitch })
  await user.click(toggle)
  const dialog = within(
    screen.getByRole('dialog', { name: 'Regel abschalten?' }),
  )
  await dialog.findByText('2 Briefe liegen danach in keinem Ordner mehr.')
  await user.click(dialog.getByRole('button', { name: 'Abschalten' }))
  const undo = await screen.findByRole('button', { name: 'Rückgängig' })
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(undo)

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(writes().filter(([method]) => method === 'PATCH')).toEqual([
    ['PATCH', '/api/filing-rules/13', { enabled: false }],
  ])
  expect(undo).toBeEnabled()
  expect(toggle).toBeEnabled()
  expect(toggle).not.toBeChecked()
})

it('restores a deleted rule in its disabled state', async () => {
  const { user, writes } = renderRules({
    initial: [offRule],
    respond(method, path, setRules) {
      if (path.endsWith('/preview'))
        return Response.json({ letters: 0, nowUnfiled: 0, newlyFiled: 0 })
      if (method === 'DELETE') {
        setRules([])
        return new Response(null, { status: 204 })
      }
      if (method === 'POST') {
        setRules([{ ...offRule, id: 15 }])
        return Response.json({ id: 15 }, { status: 201 })
      }
    },
  })
  await user.click(
    await screen.findByRole('button', {
      name: 'Regel „Briefart: Bescheid → Faltkarten“ löschen',
    }),
  )
  const dialog = within(screen.getByRole('dialog', { name: 'Regel löschen?' }))
  expect(
    await dialog.findByText('Es ändert sich an keinem Brief etwas.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['POST', '/api/filing-rules/preview', { delete: { id: 14 } }],
  ])
  await user.click(dialog.getByRole('button', { name: 'Löschen' }))
  expect(await screen.findByText('Regel gelöscht.')).toBeVisible()
  expect(
    screen.queryByText('Briefart: Bescheid → Faltkarten'),
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Rückgängig' }))
  expect(
    await screen.findByRole('switch', {
      name: 'Regel „Briefart: Bescheid → Faltkarten“ an',
    }),
  ).not.toBeChecked()
  expect(writes()).toEqual([
    ['POST', '/api/filing-rules/preview', { delete: { id: 14 } }],
    ['DELETE', '/api/filing-rules/14', undefined],
    [
      'POST',
      '/api/filing-rules',
      { condition: { docType: 'bescheid' }, folderId: 9, enabled: false },
    ],
  ])
})

it('asks again for a preview after a change to the draft and blocks saving if it fails', async () => {
  let previews = 0
  const { user, writes } = renderRules({
    respond(_method, path) {
      if (path !== '/api/filing-rules/preview') return
      previews += 1
      return previews === 1
        ? Response.json({ letters: 5, nowUnfiled: 0, newlyFiled: 0 })
        : Response.json(
            { message: 'Diese Regel gibt es schon.' },
            { status: 409 },
          )
    },
  })
  await user.click(await screen.findByRole('button', { name: 'Neue Regel' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Neue Regel' }))
  await user.click(dialog.getByRole('radio', { name: 'Briefart' }))
  const type = dialog.getByRole('combobox', { name: 'Briefart' })
  expect(dialog.getByRole('option', { name: 'Mahnung' })).toHaveValue('mahnung')
  await user.selectOptions(type, 'mahnung')
  await user.selectOptions(
    dialog.getByRole('combobox', { name: 'Ordner' }),
    '7',
  )
  await user.click(dialog.getByRole('button', { name: 'Vorschau ansehen' }))
  expect(
    await dialog.findByText('Die Ablage ändert sich bei 5 Briefen.'),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Zurück' }))
  await user.selectOptions(type, 'bescheid')
  await user.click(dialog.getByRole('button', { name: 'Vorschau ansehen' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Diese Regel gibt es schon.',
  )
  expect(dialog.getByRole('button', { name: 'Speichern' })).toBeDisabled()
  expect(writes()).toEqual([
    [
      'POST',
      '/api/filing-rules/preview',
      { create: { condition: { docType: 'mahnung' }, folderId: 7 } },
    ],
    [
      'POST',
      '/api/filing-rules/preview',
      { create: { condition: { docType: 'bescheid' }, folderId: 7 } },
    ],
  ])
})

it('lets the dialog be cancelled while the preview is still loading', async () => {
  const { user, writes } = renderRules({
    initial: [senderRule],
    respond(method, path) {
      if (path === '/api/filing-rules/preview')
        return new Promise<Response>(() => {})
    },
  })

  await user.click(await screen.findByRole('switch', { name: senderSwitch }))
  const dialog = screen.getByRole('dialog', { name: 'Regel abschalten?' })
  expect(
    within(dialog).getByRole('button', { name: 'Abschalten' }),
  ).toBeDisabled()
  await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(writes().filter(([method]) => method === 'PATCH')).toEqual([])
})
