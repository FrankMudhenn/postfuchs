import '@testing-library/jest-dom/vitest'
import type { DocumentDetail, HistoryResponse } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setServerTimeZone } from '@/lib/calendar'
import { documentActions } from '@/lib/documents'
import { setLanguage } from '@/lib/i18n'
import { HistoryPanel } from './history-panel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const invoice = {
  id: 12,
  docType: 'rechnung',
  letterDate: '2026-11-01',
  receivedAt: '2026-11-02 08:00:00',
  fileName: 'rechnung.pdf',
  phone: '0800 2222222',
}
const reminder = {
  id: 13,
  docType: 'mahnung',
  letterDate: '2026-11-15',
  receivedAt: '2026-11-16 08:00:00',
  fileName: 'mahnung.pdf',
  phone: '0800 1111111',
}

const call: HistoryResponse['entries'][number] = {
  id: 7,
  letter: invoice,
  kind: 'telefonat',
  text: 'Rückruf zugesagt.',
  contactName: 'Frau Beispiel',
  contactPhone: '0123 / 45 67-89',
  occurredAt: '2026-11-20T09:00:00.000Z',
  createdBy: 'Erika',
  updatedAt: '2026-11-21T10:00:00.000Z',
  updatedBy: 'Max',
  followUp: {
    on: '2026-11-21',
    version: '9:2026-11-20T09:00:00.000Z',
    due: true,
    overdue: true,
    doneAt: null,
    doneBy: null,
    notNeeded: false,
  },
  relatedNoteId: null,
  relatedTaskId: null,
  event: null,
}

const moved: HistoryResponse['entries'][number] = {
  id: 8,
  letter: reminder,
  kind: 'wiedervorlage',
  text: 'Wiedervorlage vom 18.11.2026 auf den 21.11.2026 verschoben.',
  contactName: null,
  contactPhone: null,
  occurredAt: '2026-11-18T09:00:00.000Z',
  createdBy: 'Erika',
  updatedAt: null,
  updatedBy: null,
  followUp: null,
  relatedNoteId: 7,
  relatedTaskId: null,
  event: null,
}

function renderPanel(fetchMock: typeof fetch, client = new QueryClient()) {
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HistoryPanel scope={{ documentId: 12 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function answers(entries: HistoryResponse['entries']) {
  return vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/documents/12/history')
      return Response.json({
        entries,
        letters: [invoice],
        defaultDocumentId: 12,
      })
    if (input === '/api/notes' && init?.method === 'POST')
      return Response.json({ id: 9 }, { status: 201 })
    if (input === '/api/notes/7' && init?.method === 'PUT')
      return Response.json({ id: 7 })
    if (input === '/api/notes/7/follow-up/done' && init?.method === 'POST')
      return Response.json({ id: 7 })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
}

it('shows a save error offline and lets the user cancel the new entry', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/notes' && init?.method === 'POST')
      throw new Error('Offline darf nichts gesendet werden.')
    return Response.json({
      entries: [],
      letters: [invoice],
      defaultDocumentId: 12,
    })
  })
  renderPanel(fetchMock)
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('button', { name: 'Eintrag hinzufügen' }),
  )
  const form = within(screen.getByRole('form', { name: 'Neuer Eintrag' }))
  const note = form.getByLabelText('Notiz')
  await user.type(note, 'Unterlagen geprüft.')

  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(form.getByRole('button', { name: 'Speichern' }))

  expect(await form.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(note).toHaveValue('Unterlagen geprüft.')
  const cancel = form.getByRole('button', { name: 'Abbrechen' })
  expect(cancel).toBeEnabled()
  await user.click(cancel)
  expect(
    screen.queryByRole('form', { name: 'Neuer Eintrag' }),
  ).not.toBeInTheDocument()
})

it.each([
  {
    open: null,
    submit: /: erledigt$/u,
    path: '/api/notes/7/follow-up/done',
    method: 'POST',
    busyLabel: 'Wird als erledigt markiert …',
  },
  {
    open: /: löschen$/u,
    submit: 'Wirklich löschen',
    cancelLabel: 'Behalten',
    path: '/api/notes/7',
    method: 'DELETE',
    busyLabel: 'Wird gelöscht …',
  },
  {
    open: 'Eintrag hinzufügen',
    submit: 'Speichern',
    cancelLabel: 'Abbrechen',
    formName: 'Neuer Eintrag',
    path: '/api/notes',
    method: 'POST',
    busyLabel: 'Wird gespeichert …',
  },
  {
    open: /: bearbeiten$/u,
    submit: 'Änderung speichern',
    cancelLabel: 'Abbrechen',
    formName: 'Eintrag bearbeiten',
    path: '/api/notes/7',
    method: 'PUT',
    busyLabel: 'Wird gespeichert …',
  },
  {
    open: /: verschieben$/u,
    submit: 'Übernehmen',
    path: '/api/notes/7/follow-up',
    method: 'PUT',
    busyLabel: 'Wird gespeichert …',
  },
])(
  'sends one request and announces progress for $submit',
  async ({ open, submit, path, method, busyLabel, cancelLabel, formName }) => {
    const reply = Promise.withResolvers<Response>()
    const respond = answers([call])
    const fetchMock = vi.fn<typeof fetch>((input, init) =>
      input === path && init?.method === method
        ? reply.promise
        : respond(input, init),
    )
    const user = userEvent.setup()
    renderPanel(fetchMock)
    const panel = within(screen.getByRole('region', { name: 'Verlauf' }))
    if (open) await user.click(await panel.findByRole('button', { name: open }))
    if (submit === 'Speichern')
      await user.type(panel.getByLabelText('Notiz'), 'Unterlagen geprüft.')
    if (submit === 'Übernehmen')
      await user.selectOptions(
        panel.getByLabelText('Neuer Tag'),
        'In einer Woche',
      )
    const button = await panel.findByRole('button', { name: submit })

    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(await panel.findByText(busyLabel)).toHaveAttribute(
      'aria-live',
      'polite',
    )
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toBeDisabled()
    await user.click(button)
    if (cancelLabel) {
      const cancel = panel.getByRole('button', { name: cancelLabel })
      expect(cancel).toBeDisabled()
      await user.click(cancel)
      expect(button).toBeVisible()
      if (formName)
        expect(panel.getByRole('form', { name: formName })).toBeVisible()
    }
    expect(
      fetchMock.mock.calls
        .filter(([input]) => input !== '/api/documents/12/history')
        .map(([input, init]) => [input, init?.method]),
    ).toEqual([[path, method]])

    reply.resolve(
      Response.json({ message: 'Speichern fehlgeschlagen.' }, { status: 500 }),
    )
    expect(await panel.findByText('Speichern fehlgeschlagen.')).toBeVisible()
    expect(button).toBeEnabled()
  },
)

it('sends a phone call with contact and a quick follow-up as entered', async () => {
  const user = userEvent.setup()
  const fetchMock = answers([])
  renderPanel(fetchMock)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  expect(
    await panel.findByText(
      'Noch keine Einträge. Notizen bleiben bei PostFuchs und gehen nie an die KI.',
    ),
  ).toBeVisible()

  await user.click(panel.getByRole('button', { name: 'Eintrag hinzufügen' }))
  const form = within(panel.getByRole('form', { name: 'Neuer Eintrag' }))
  await user.selectOptions(form.getByLabelText('Art'), 'Telefonat')
  await user.type(form.getByLabelText('Gesprächspartner'), 'Herr Muster')
  await user.type(form.getByLabelText('Telefonnummer'), '0170 1234567')
  await user.type(form.getByLabelText('Notiz'), 'Ratenzahlung besprochen.')
  await user.selectOptions(form.getByLabelText('Wiedervorlage'), 'In 3 Tagen')
  await user.click(form.getByRole('button', { name: 'Speichern' }))

  const post = fetchMock.mock.calls.find(([input]) => input === '/api/notes')
  expect(post?.[1]?.method).toBe('POST')
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({
    documentId: 12,
    kind: 'telefonat',
    text: 'Ratenzahlung besprochen.',
    contactName: 'Herr Muster',
    contactPhone: '0170 1234567',
    occurredAt: null,
    followUp: { inDays: 3 },
  })
})

it('waits for a date before saving an own follow-up day', async () => {
  // The follow-up day must not be in the past (#117): fix today.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-02-01T10:00:00Z'))
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const user = userEvent.setup()
  const fetchMock = answers([])
  renderPanel(fetchMock)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  await user.click(
    await panel.findByRole('button', { name: 'Eintrag hinzufügen' }),
  )
  const form = within(panel.getByRole('form', { name: 'Neuer Eintrag' }))
  await user.type(form.getByLabelText('Notiz'), 'Kündigungsfrist prüfen.')
  await user.selectOptions(
    form.getByLabelText('Wiedervorlage'),
    'Eigenes Datum …',
  )
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled()
  await user.type(form.getByLabelText('Datum der Wiedervorlage'), '2027-02-15')
  await user.click(form.getByRole('button', { name: 'Speichern' }))

  const post = fetchMock.mock.calls.find(([input]) => input === '/api/notes')
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    kind: 'notiz',
    text: 'Kündigungsfrist prüfen.',
    contactName: null,
    contactPhone: null,
    followUp: { on: '2027-02-15' },
  })
})

it('shows who wrote and edited an entry, its follow-up, and recorded steps without actions', async () => {
  const user = userEvent.setup()
  const fetchMock = answers([call, moved])
  renderPanel(fetchMock)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const [first, second] = await panel.findAllByRole('listitem')

  const entry = within(first!)
  expect(entry.getByText('Rückruf zugesagt.')).toBeVisible()
  expect(entry.getByText('von Erika')).toBeVisible()
  expect(entry.getByText(/^Mit Frau Beispiel/u)).toBeVisible()
  expect(entry.getByRole('link', { name: '0123 / 45 67-89' })).toHaveAttribute(
    'href',
    'tel:0123456789',
  )
  expect(entry.getByText('Wiedervorlage am 21.11.2026')).toBeVisible()
  expect(entry.getByText('überfällig')).toBeVisible()
  expect(entry.getByText(/^bearbeitet am .* von Max$/u)).toBeVisible()

  const recorded = within(second!)
  expect(
    recorded.getByText(
      'Wiedervorlage vom 18.11.2026 auf den 21.11.2026 verschoben.',
    ),
  ).toBeVisible()
  expect(recorded.queryByRole('button')).toBeNull()

  await user.click(entry.getByRole('button', { name: /: erledigt$/u }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/notes/7/follow-up/done',
    expect.objectContaining({ method: 'POST' }),
  )
})

it('applies no follow-up day chosen in a form that was closed again', async () => {
  const user = userEvent.setup()
  renderPanel(answers([call]))
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const entry = within(await panel.findByRole('listitem'))
  const toggle = entry.getByRole('button', { name: /: verschieben$/u })
  await user.click(toggle)
  await user.selectOptions(entry.getByLabelText('Neuer Tag'), 'In einer Woche')
  expect(entry.getByRole('button', { name: 'Übernehmen' })).toBeEnabled()
  await user.click(toggle)
  await user.click(toggle)
  expect(entry.getByLabelText('Neuer Tag')).toHaveValue('')
  expect(entry.getByRole('button', { name: 'Übernehmen' })).toBeDisabled()
})

it('reloads the history when the letter moves into another case', async () => {
  let assigned = false
  const letter: DocumentDetail = {
    id: 12,
    analysisRevision: 0,
    letterDate: null,
    letterDateState: 'eingang',
    receivedAt: '2026-11-22 08:00:00',
    docType: null,
    sender: null,
    summary: null,
    originalFileName: 'scan-0012.pdf',
    source: 'scan',
    legacy: false,
    status: 'fertig',
    ocrStatus: 'complete',
    analysisStatus: 'complete',
    analysisCost: null,
    analysisWaitsUntil: null,
    letterState: null,
    sentToProvider: false,
    processingError: null,
    processingErrorCode: null,
    qualityWarning: null,
    analysisError: null,
    analysisErrorDetails: null,
    canRetry: false,
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: false,
    hasPdf: true,
    pageCount: 1,
    heldPageCount: null,
    userFields: ['case'],
    paymentDismissed: false,
    crossedHint: null,
    crossedOpened: false,
    tags: [],
    folders: [],
    removedFolders: [],
    case: null,
    contracts: [],
    payments: [],
    tasks: [],
    onBehalf: null,
  }
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/documents/12/history')
      return Response.json({
        entries: assigned ? [call] : [],
        letters: [invoice],
        defaultDocumentId: 12,
      })
    if (input === '/api/documents/12/case' && init?.method === 'PUT') {
      assigned = true
      return Response.json(letter)
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  const client = new QueryClient()
  renderPanel(fetchMock, client)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  expect(await panel.findByText(/^Noch keine Einträge/u)).toBeVisible()

  await documentActions.assignCase(client, 12, { caseId: 5 })

  expect(await panel.findByText('Rückruf zugesagt.')).toBeVisible()
})

it('reloads the history after a refusal, e.g. done meanwhile in another tab', async () => {
  const user = userEvent.setup()
  let done = false
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/documents/12/history')
      return Response.json({
        entries: [
          done
            ? {
                ...call,
                followUp: {
                  ...call.followUp!,
                  due: false,
                  overdue: false,
                  doneAt: '2026-11-22T08:00:00.000Z',
                  doneBy: 'Max',
                },
              }
            : call,
        ],
        letters: [invoice],
        defaultDocumentId: 12,
      })
    if (input === '/api/notes/7' && init?.method === 'PUT')
      return Response.json({ id: 7 })
    if (input === '/api/notes/7/follow-up/done' && init?.method === 'POST') {
      done = true
      return Response.json(
        {
          message:
            'Die Wiedervorlage ist schon erledigt. Bitte lade die Seite neu.',
        },
        { status: 409 },
      )
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPanel(fetchMock)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const entry = within(await panel.findByRole('listitem'))
  await user.click(entry.getByRole('button', { name: /: erledigt$/u }))

  expect(await entry.findByText(/^erledigt am .* von Max$/u)).toBeVisible()
  expect(entry.queryByRole('button', { name: /: erledigt$/u })).toBeNull()
})

it('sends the shown follow-up and displays a conflict beside the refreshed date', async () => {
  const user = userEvent.setup()
  let rescheduled = false
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/documents/12/history')
      return Response.json({
        entries: [
          rescheduled
            ? {
                ...call,
                followUp: {
                  ...call.followUp!,
                  on: '2026-12-15',
                  version: '9:2026-11-22T08:00:00.000Z',
                  due: false,
                  overdue: false,
                },
              }
            : call,
        ],
        letters: [invoice],
        defaultDocumentId: 12,
      })
    if (input === '/api/notes/7/follow-up/done' && init?.method === 'POST') {
      rescheduled = true
      return Response.json(
        {
          code: 'seen-changed',
          message:
            'Die Wiedervorlage wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
        },
        { status: 409 },
      )
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPanel(fetchMock)
  const entry = within(await screen.findByRole('listitem'))
  expect(entry.getByText('Wiedervorlage am 21.11.2026')).toBeVisible()
  await user.click(entry.getByRole('button', { name: /: verschieben$/u }))
  await user.selectOptions(entry.getByLabelText('Neuer Tag'), 'In einer Woche')
  await user.click(entry.getByRole('button', { name: /: erledigt$/u }))

  expect(await entry.findByRole('alert')).toHaveTextContent(
    'Die Wiedervorlage wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  )
  expect(entry.getByRole('alert')).toBeVisible()
  expect(await entry.findByText('Wiedervorlage am 15.12.2026')).toBeVisible()
  expect(entry.getByLabelText('Neuer Tag')).toHaveValue('7')
  const posts = fetchMock.mock.calls.filter(
    ([input]) => input === '/api/notes/7/follow-up/done',
  )
  expect(posts).toHaveLength(1)
  expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({
    seen: { on: '2026-11-21', version: '9:2026-11-20T09:00:00.000Z' },
  })
})

it('closes a stale note edit, reports the conflict above the history and reloads the note', async () => {
  const user = userEvent.setup()
  let corrected = false
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/documents/12/history')
      return Response.json({
        entries: [
          corrected
            ? { ...call, text: 'Die Unterlagen kommen per Post.' }
            : call,
        ],
        letters: [invoice],
        defaultDocumentId: 12,
      })
    if (input === '/api/notes/7' && init?.method === 'PUT') {
      corrected = true
      return Response.json(
        {
          code: 'seen-changed',
          message:
            'Die Notiz wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
        },
        { status: 409 },
      )
    }
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  renderPanel(fetchMock)
  await user.click(
    await screen.findByRole('button', { name: /: bearbeiten$/u }),
  )
  const form = within(screen.getByRole('form', { name: 'Eintrag bearbeiten' }))
  const phone = form.getByLabelText('Telefonnummer')
  await user.clear(phone)
  await user.type(phone, '0123 200')
  await user.click(form.getByRole('button', { name: 'Änderung speichern' }))

  await waitFor(() =>
    expect(
      screen.queryByRole('form', { name: 'Eintrag bearbeiten' }),
    ).toBeNull(),
  )
  const history = within(screen.getByRole('region', { name: 'Verlauf' }))
  const alert = history.getByRole('alert')
  expect(
    within(alert).getByText(
      'Die Notiz wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
      { exact: true },
    ),
  ).toBeVisible()
  expect(
    await history.findByText('Die Unterlagen kommen per Post.'),
  ).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(
      ([input]) => input === '/api/documents/12/history',
    ),
  ).toHaveLength(2)
  const puts = fetchMock.mock.calls.filter(
    ([input]) => input === '/api/notes/7',
  )
  expect(puts).toHaveLength(1)
  expect(JSON.parse(String(puts[0]?.[1]?.body))).toEqual({
    kind: 'telefonat',
    text: 'Rückruf zugesagt.',
    contactName: 'Frau Beispiel',
    contactPhone: '0123 200',
    occurredAt: '2026-11-20T09:00:00.000Z',
    seen: {
      kind: 'telefonat',
      text: 'Rückruf zugesagt.',
      contactName: 'Frau Beispiel',
      contactPhone: '0123 / 45 67-89',
      occurredAt: '2026-11-20T09:00:00.000Z',
    },
  })
})

it.each([
  [400, 'Der Zeitpunkt darf nicht in der Zukunft liegen.'],
  [
    409,
    'Diesen Eintrag hat PostFuchs selbst angelegt; er lässt sich nicht ändern.',
  ],
])('keeps the note edit open after HTTP %i', async (status, message) => {
  const user = userEvent.setup()
  const fetchMock = answers([call])
  const respond = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (input, init) =>
    input === '/api/notes/7' && init?.method === 'PUT'
      ? Response.json({ message }, { status })
      : respond(input, init),
  )
  renderPanel(fetchMock)
  await user.click(
    await screen.findByRole('button', { name: /: bearbeiten$/u }),
  )
  const form = within(screen.getByRole('form', { name: 'Eintrag bearbeiten' }))
  const phone = form.getByLabelText('Telefonnummer')
  await user.clear(phone)
  await user.type(phone, '0123 200')
  await user.click(form.getByRole('button', { name: 'Änderung speichern' }))

  expect(await form.findByRole('alert')).toHaveTextContent(message)
  expect(phone).toHaveValue('0123 200')
})

it('keeps the note draft when the save and the history reload both lose the connection', async () => {
  let disconnected = false
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/notes/7' && init?.method === 'PUT') disconnected = true
    if (disconnected) throw new TypeError('Failed to fetch')
    return Response.json({
      entries: [call],
      letters: [invoice],
      defaultDocumentId: 12,
    })
  })
  renderPanel(
    fetchMock,
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('button', { name: /: bearbeiten$/u }),
  )
  const form = within(screen.getByRole('form', { name: 'Eintrag bearbeiten' }))
  const phone = form.getByLabelText('Telefonnummer')
  await user.clear(phone)
  await user.type(phone, '0123 200')
  await user.click(form.getByRole('button', { name: 'Änderung speichern' }))

  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2))
  expect(form.getByRole('alert')).toHaveTextContent(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
  expect(phone).toBeVisible()
  expect(phone).toHaveValue('0123 200')
})

it('names the letter of each entry and lets a new entry go to another letter of the case', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/cases/5/history')
      return Response.json({
        entries: [call],
        letters: [reminder, invoice],
        defaultDocumentId: 13,
      })
    if (input === '/api/notes' && init?.method === 'POST')
      return Response.json({ id: 9 }, { status: 201 })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistoryPanel scope={{ caseId: 5 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const entry = within(await panel.findByRole('listitem'))
  expect(
    entry.getByRole('link', { name: 'Rechnung vom 01.11.2026' }),
  ).toHaveAttribute('href', '/ablage/12')

  await user.click(panel.getByRole('button', { name: 'Eintrag hinzufügen' }))
  const form = within(panel.getByRole('form', { name: 'Neuer Eintrag' }))
  const letter = form.getByLabelText('Gehört zum Brief')
  expect(letter).toHaveDisplayValue('Mahnung vom 15.11.2026')
  await user.selectOptions(letter, 'Rechnung vom 01.11.2026')
  await user.type(form.getByLabelText('Notiz'), 'Zur Rechnung.')
  await user.click(form.getByRole('button', { name: 'Speichern' }))

  const post = fetchMock.mock.calls.find(([input]) => input === '/api/notes')
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    documentId: 12,
    text: 'Zur Rechnung.',
  })
})

it('says which entries belong to the letter shown', async () => {
  renderPanel(answers([call]))
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const entry = within(await panel.findByRole('listitem'))
  expect(entry.getByText('zu diesem Brief')).toBeVisible()
  expect(entry.queryByRole('link', { name: /vom 01\.11\.2026/u })).toBeNull()
})

it('says that nothing can be written without a letter', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json({
        entries: [],
        letters: [],
        defaultDocumentId: null,
      }),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistoryPanel scope={{ caseId: 6 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  expect(
    await panel.findByText(
      'Notizen gehören immer zu einem Brief. Hier gibt es keinen Brief, zu dem du etwas eintragen kannst.',
    ),
  ).toBeVisible()
  expect(panel.queryByRole('button', { name: 'Eintrag hinzufügen' })).toBeNull()
})

it('suggests the number of the letter chosen, and tells letters of the same name apart', async () => {
  const user = userEvent.setup()
  const twin = {
    ...invoice,
    id: 14,
    fileName: 'rechnung-kopie.pdf',
    phone: null,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json({
        entries: [],
        letters: [reminder, invoice, twin],
        defaultDocumentId: 13,
      }),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistoryPanel scope={{ caseId: 5 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  await user.click(
    await panel.findByRole('button', { name: 'Eintrag hinzufügen' }),
  )
  const form = within(panel.getByRole('form', { name: 'Neuer Eintrag' }))
  const letter = form.getByLabelText('Gehört zum Brief')
  expect(
    within(letter)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Mahnung vom 15.11.2026',
    'Rechnung vom 01.11.2026 (rechnung.pdf)',
    'Rechnung vom 01.11.2026 (rechnung-kopie.pdf)',
  ])
  await user.selectOptions(form.getByLabelText('Art'), 'Telefonat')
  expect(form.getByLabelText('Telefonnummer')).toHaveAttribute(
    'placeholder',
    '0800 1111111',
  )
  await user.selectOptions(letter, 'Rechnung vom 01.11.2026 (rechnung.pdf)')
  await user.click(
    form.getByRole('button', { name: 'Nummer des Absenders übernehmen' }),
  )
  expect(form.getByLabelText('Telefonnummer')).toHaveValue('0800 2222222')
})

it('asks for the letter again when the chosen one left the case meanwhile', async () => {
  const user = userEvent.setup()
  let moved = false
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/api/cases/5/history')
      return Response.json({
        entries: [],
        letters: moved ? [invoice] : [reminder, invoice],
        defaultDocumentId: moved ? 12 : 13,
      })
    if (input === '/api/notes' && init?.method === 'POST')
      return Response.json({ id: 9 }, { status: 201 })
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HistoryPanel scope={{ caseId: 5 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  await user.click(
    await panel.findByRole('button', { name: 'Eintrag hinzufügen' }),
  )
  const form = within(panel.getByRole('form', { name: 'Neuer Eintrag' }))
  await user.type(form.getByLabelText('Notiz'), 'Entwurf bleibt.')
  // The reminder moves to another case in another tab.
  moved = true
  await client.invalidateQueries()
  expect(
    await form.findByText(
      'Der gewählte Brief gehört nicht mehr hierher. Bitte wähle den Brief neu.',
    ),
  ).toBeVisible()
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled()
  expect(form.getByLabelText('Notiz')).toHaveValue('Entwurf bleibt.')

  await user.selectOptions(
    form.getByLabelText('Gehört zum Brief'),
    'Rechnung vom 01.11.2026',
  )
  await user.click(form.getByRole('button', { name: 'Speichern' }))
  const post = fetchMock.mock.calls.find(([input]) => input === '/api/notes')
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    documentId: 12,
    text: 'Entwurf bleibt.',
  })
})

it('tells entries of letters with the same name apart in the list too', async () => {
  const twin = { ...invoice, id: 14, fileName: 'rechnung-kopie.pdf' }
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      Response.json({
        entries: [{ ...call, letter: twin }],
        letters: [reminder, invoice, twin],
        defaultDocumentId: 13,
      }),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HistoryPanel scope={{ caseId: 5 }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  const entry = within(await panel.findByRole('listitem'))
  expect(
    entry.getByRole('link', {
      name: 'Rechnung vom 01.11.2026 (rechnung-kopie.pdf)',
    }),
  ).toHaveAttribute('href', '/ablage/14')
})

it('shows a recorded task in the history without editing controls', async () => {
  renderPanel(
    answers([
      {
        ...moved,
        kind: 'aufgabe',
        text: 'Frist „Widerspruch einlegen“ (21.11.2026) erledigt.',
        relatedNoteId: null,
        relatedTaskId: 7,
      },
    ]),
  )
  const entry = within(
    await screen.findByRole('listitem', { name: /^Aufgabe vom /u }),
  )
  expect(entry.getByText('Aufgabe', { exact: true })).toBeVisible()
  expect(entry.getByText('von PostFuchs aufgezeichnet')).toBeVisible()
  expect(
    entry.getByText('Frist „Widerspruch einlegen“ (21.11.2026) erledigt.'),
  ).toBeVisible()
  expect(entry.queryByRole('button')).not.toBeInTheDocument()
})

it('shows a recorded payment in the history without editing controls', async () => {
  renderPanel(
    answers([
      {
        ...moved,
        kind: 'zahlung',
        text: 'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
        relatedNoteId: null,
      },
    ]),
  )
  const entry = within(
    await screen.findByRole('listitem', { name: /^Zahlung vom /u }),
  )
  expect(entry.getByText('Zahlung', { exact: true })).toBeVisible()
  expect(entry.getByText('von PostFuchs aufgezeichnet')).toBeVisible()
  expect(entry.queryByRole('button')).not.toBeInTheDocument()
})

it('shows a deferral in English and opens its stored text for editing', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await setLanguage('de')
    localStorage.clear()
  })
  await setLanguage('en')
  const text =
    'Zahlung zurückgestellt bis 15.12.2026 (Frist ist geklärt). Grund: Rückfrage beim Amt'
  renderPanel(
    answers([
      {
        ...call,
        kind: 'notiz',
        text,
        followUp: null,
        event: {
          event: 'payment-deferred',
          params: {
            until: '2026-12-15',
            deadlineCleared: true,
            reason: 'Rückfrage beim Amt',
          },
        },
      },
    ]),
  )
  expect(
    await screen.findByText(
      'Payment deferred until 15/12/2026 (deadline settled). Reason: Rückfrage beim Amt',
    ),
  ).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: /: edit$/u }))
  const form = await screen.findByRole('form', { name: 'Edit entry' })
  expect(within(form).getByDisplayValue(text)).toBeVisible()
})

it('saves "Jetzt" when editing an entry in the same minute', async () => {
  // The entry is from 09:00:00 UTC; "Jetzt" is 40 seconds later (#117).
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T09:00:40Z'))
  onTestFinished(() => {
    vi.useRealTimers()
  })
  setServerTimeZone('Europe/Berlin')
  const user = userEvent.setup()
  const fetchMock = answers([call])
  renderPanel(fetchMock)
  const panel = within(await screen.findByRole('region', { name: 'Verlauf' }))
  await user.click(await panel.findByRole('button', { name: /: bearbeiten$/ }))
  const form = within(panel.getByRole('form', { name: 'Eintrag bearbeiten' }))
  await user.click(form.getByRole('button', { name: 'Jetzt' }))
  await user.click(form.getByRole('button', { name: 'Änderung speichern' }))

  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([input]) => input === '/api/notes/7'),
    ).toBe(true),
  )
  const put = fetchMock.mock.calls.find(([input]) => input === '/api/notes/7')
  expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({
    occurredAt: '2026-11-20T09:00:40.000Z',
  })
})
