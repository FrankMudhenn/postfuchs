import '@testing-library/jest-dom/vitest'
import type { CaseChoice, DocumentDetail } from '@postfuchs/shared'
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
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { CaseAssignDialog, type CaseAssignTarget } from './case-assign-dialog'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const sameSender = { id: 4, name: 'Fährfuchs-Kontor' }
const otherSender = { id: 8, name: 'Möwenpost' }
const harbor: CaseChoice = {
  id: 71,
  title: 'Hafenlaterne',
  status: 'offen',
  sender: sameSender,
  lastLetter: {
    id: 24,
    letterDate: '2026-04-03',
    receivedAt: '2026-04-05 09:00:00',
    docType: 'mahnung',
  },
  state: { kind: 'payment_open', paymentId: 52, deferredUntil: '2026-04-12' },
  documentCount: 2,
}
const fleet: CaseChoice = {
  id: 72,
  title: 'Segelplan',
  status: 'erledigt',
  sender: otherSender,
  lastLetter: {
    id: 25,
    letterDate: null,
    receivedAt: '2026-05-06 09:00:00',
    docType: 'bescheid',
  },
  state: { kind: 'done', doneOn: '2026-05-07' },
  documentCount: 1,
}

function renderDialog({
  target = {},
  load = () => Response.json({ cases: [harbor, fleet] }),
  save = () =>
    Response.json(
      { message: 'Der Vorgang konnte nicht gespeichert werden.' },
      { status: 409 },
    ),
}: {
  target?: Partial<CaseAssignTarget>
  load?: () => Response | Promise<Response>
  save?: () => Response | Promise<Response>
} = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (path, init) => {
    if (path === '/api/documents/case-choices' && init?.method === 'GET')
      return load()
    if (path === '/api/documents/35/case' && init?.method === 'PUT')
      return save()
    return Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const onAssigned = vi.fn()
  function Example() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button onClick={() => setOpen(true)}>Dialog öffnen</button>
        <CaseAssignDialog
          target={
            open
              ? {
                  documentId: 35,
                  description: 'Rechnung für Papiersegel',
                  currentCaseId: null,
                  sender: sameSender,
                  allowRemove: false,
                  ...target,
                }
              : null
          }
          onClose={() => setOpen(false)}
          onAssigned={onAssigned}
        />
      </>
    )
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Example />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  async function openDialog() {
    await user.click(screen.getByRole('button', { name: 'Dialog öffnen' }))
    return within(screen.getByRole('dialog', { name: 'Vorgang zuordnen' }))
  }
  function savedBodies(): unknown[] {
    return fetchMock.mock.calls
      .filter(
        ([path, init]) =>
          path === '/api/documents/35/case' && init?.method === 'PUT',
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as unknown)
  }
  return { user, openDialog, fetchMock, savedBodies, onAssigned }
}

it('groups cases by sender and shows their last letter and unlinked badge', async () => {
  const { openDialog } = renderDialog()
  const dialog = await openDialog()
  expect(dialog.getByText('Rechnung für Papiersegel')).toBeVisible()
  const search = dialog.getByRole('searchbox', { name: 'Vorgang suchen' })
  expect(search).toHaveFocus()
  expect(search).toHaveAttribute('placeholder', 'Name, Absender oder Briefart')
  const own = within(
    await dialog.findByRole('region', {
      name: 'Vorgänge von Fährfuchs-Kontor',
    }),
  )
  const other = within(dialog.getByRole('region', { name: 'Andere Absender' }))
  expect(
    own.getByRole('heading', { name: 'Vorgänge von Fährfuchs-Kontor' }),
  ).toBeVisible()
  expect(other.getByRole('heading', { name: 'Andere Absender' })).toBeVisible()
  expect(own.getByRole('radio', { name: /Hafenlaterne/u })).toBeVisible()
  expect(own.getByText('Letzter Brief: 03.04.2026 · Mahnung')).toBeVisible()
  expect(
    own.getByText('Zahlung offen · zurückgestellt bis 12.04.2026'),
  ).toBeVisible()
  expect(other.getByRole('radio', { name: /Segelplan/u })).toBeVisible()
  expect(other.getByText('Letzter Brief: 06.05.2026 · Bescheid')).toBeVisible()
  expect(other.getByText('erledigt', { exact: true })).toBeVisible()
  expect(other.getByText('Erledigt am 07.05.2026')).toBeVisible()
  expect(dialog.queryByRole('link')).toBeNull()
  expect(
    dialog.queryByRole('radio', { name: 'Keinem Vorgang zuordnen' }),
  ).toBeNull()
})

it('finds all search words across title, sender, date and document type', async () => {
  const { openDialog, user, savedBodies } = renderDialog({
    target: { sender: null, allowRemove: true },
  })
  const dialog = await openDialog()
  const all = within(
    await dialog.findByRole('region', { name: 'Alle Vorgänge' }),
  )
  expect(dialog.getAllByRole('region')).toHaveLength(1)
  expect(all.getAllByRole('radio')).toHaveLength(2)
  expect(
    dialog.queryByRole('radio', { name: 'Keinem Vorgang zuordnen' }),
  ).toBeNull()
  expect(
    dialog.getByText('Wähle einen Vorgang für den Brief und seine Zahlungen.'),
  ).toHaveAttribute('aria-live', 'polite')
  expect(dialog.getByRole('button', { name: 'Zuordnen' })).toBeDisabled()

  const search = dialog.getByRole('searchbox', { name: 'Vorgang suchen' })
  await user.type(search, 'HAFEN FÄHRFUCHS')
  const matching = all.getByRole('radio', { name: /Hafenlaterne/u })
  expect(all.getAllByRole('radio')).toEqual([matching])
  await user.click(matching)
  expect(
    dialog.getByText(
      'Der Brief und seine Zahlungen gehören dann zum Vorgang „Hafenlaterne“. PostFuchs markiert dabei keine Zahlung als bezahlt.',
    ),
  ).toBeVisible()
  await user.click(search)
  await user.keyboard('{Enter}')
  expect(savedBodies()).toEqual([])

  await user.clear(search)
  await user.type(search, '06.05.2026 BESCHEID')
  expect(all.getAllByRole('radio')).toHaveLength(2)
  expect(all.getByRole('radio', { name: /Segelplan/u })).toBeVisible()
  expect(matching).toBeVisible()
  expect(matching).toBeChecked()
  expect(dialog.queryByText('Keine passenden Vorgänge gefunden.')).toBeNull()
  await user.clear(search)
  await user.type(search, 'HAFEN FÄHRFUCHS')
  expect(dialog.getByRole('status')).toHaveTextContent(
    'Keine passenden Vorgänge gefunden.',
  )
  expect(all.getAllByRole('radio')).toHaveLength(1)
  expect(matching).toBeVisible()
  expect(matching).toBeChecked()
  await user.clear(search)
  await user.type(search, 'HAFEN BESCHEID')
  expect(dialog.getByRole('status')).toHaveTextContent(
    'Keine passenden Vorgänge gefunden.',
  )
  expect(matching).toBeVisible()
  expect(matching).toBeChecked()
})

it('shows six matches per group plus the selected case in first place', async () => {
  const cases: CaseChoice[] = [
    ...Array.from({ length: 10 }, (_, index): CaseChoice => ({
      id: index + 10,
      title: `Faltsegel ${index + 1}`,
      status: 'offen',
      sender: sameSender,
      lastLetter: null,
      state: null,
      documentCount: 0,
    })),
    ...Array.from({ length: 7 }, (_, index): CaseChoice => ({
      id: index + 30,
      title: `Segelmast ${index + 1}`,
      status: 'offen',
      sender: otherSender,
      lastLetter: null,
      state: null,
      documentCount: 0,
    })),
  ]
  const { openDialog, user } = renderDialog({
    target: { currentCaseId: 19 },
    load: () => Response.json({ cases }),
  })
  const dialog = await openDialog()
  const own = within(
    await dialog.findByRole('region', {
      name: 'Vorgänge von Fährfuchs-Kontor',
    }),
  )
  const other = within(dialog.getByRole('region', { name: 'Andere Absender' }))
  const visible = own.getAllByRole('radio')
  expect(visible).toHaveLength(7)
  expect(visible[0]).toHaveAccessibleName('Faltsegel 10 Fährfuchs-Kontor')
  expect(visible[0]).toBeChecked()
  expect(visible[6]).toHaveAccessibleName('Faltsegel 6 Fährfuchs-Kontor')
  expect(own.queryByRole('radio', { name: /Faltsegel 7/u })).toBeNull()
  expect(
    own.getByText('3 weitere Treffer – tipp oben ins Suchfeld'),
  ).toBeVisible()
  expect(other.getAllByRole('radio')).toHaveLength(6)
  expect(
    other.getByText('1 weiterer Treffer – tipp oben ins Suchfeld'),
  ).toBeVisible()
  expect(
    dialog.queryByRole('radio', { name: 'Keinem Vorgang zuordnen' }),
  ).toBeNull()
  await user.click(other.getByRole('radio', { name: 'Segelmast 5 Möwenpost' }))
  const updatedOwn = own.getAllByRole('radio')
  expect(updatedOwn).toHaveLength(6)
  expect(updatedOwn[0]).toHaveAccessibleName('Faltsegel 1 Fährfuchs-Kontor')
  expect(
    own.queryByRole('radio', { name: 'Faltsegel 10 Fährfuchs-Kontor' }),
  ).toBeNull()
  expect(
    own.getByText('4 weitere Treffer – tipp oben ins Suchfeld'),
  ).toBeVisible()
  const updatedOther = other.getAllByRole('radio')
  expect(updatedOther).toHaveLength(7)
  expect(updatedOther[0]).toHaveAccessibleName('Segelmast 5 Möwenpost')
  expect(updatedOther[0]).toBeChecked()
  expect(updatedOther[6]).toHaveAccessibleName('Segelmast 7 Möwenpost')
  expect(other.queryByText(/Treffer – tipp oben ins Suchfeld/u)).toBeNull()
})

it('says at once offline that nothing was saved and sends no request', async () => {
  const { openDialog, user, savedBodies, onAssigned } = renderDialog({
    target: { currentCaseId: 71 },
    save: () => {
      throw new Error('Offline darf nichts gesendet werden.')
    },
  })
  const dialog = await openDialog()
  expect(
    await dialog.findByRole('radio', { name: /Hafenlaterne/u }),
  ).toBeChecked()
  onlineManager.setOnline(false)
  onTestFinished(() => onlineManager.setOnline(true))
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))

  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(savedBodies()).toEqual([])
  expect(onAssigned).not.toHaveBeenCalled()
  expect(dialog.getByRole('button', { name: 'Zuordnen' })).toBeEnabled()
})

it('confirms the preselected current case', async () => {
  const savedLetter: DocumentDetail = {
    id: 35,
    analysisRevision: 0,
    letterDate: '2026-04-03',
    letterDateState: 'gelesen',
    receivedAt: '2026-04-05 09:00:00',
    docType: 'mahnung',
    sender: sameSender,
    summary: null,
    originalFileName: 'papiersegel.pdf',
    source: 'scan',
    legacy: false,
    status: 'fertig',
    letterState: null,
    ocrStatus: 'complete',
    analysisStatus: 'complete',
    analysisCost: null,
    analysisWaitsUntil: null,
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
    userFields: [],
    tags: [],
    folders: [],
    removedFolders: [],
    case: {
      id: 71,
      title: 'Hafenlaterne',
      status: 'offen',
      documentCount: 2,
      documents: [],
    },
    contracts: [],
    onBehalf: null,
    payments: [],
    tasks: [],
    paymentDismissed: false,
    crossedHint: null,
    crossedOpened: false,
  }
  const { openDialog, user, savedBodies, onAssigned } = renderDialog({
    target: { currentCaseId: 71 },
    save: () => Response.json(savedLetter),
  })
  const dialog = await openDialog()
  expect(
    await dialog.findByRole('radio', { name: /Hafenlaterne/u }),
  ).toBeChecked()
  const submit = dialog.getByRole('button', { name: 'Zuordnen' })
  expect(submit).toBeEnabled()
  await user.click(submit)
  expect(savedBodies()).toEqual([{ caseId: 71 }])
  await waitFor(() =>
    expect(onAssigned).toHaveBeenCalledWith(
      'Vorgang „Hafenlaterne“ zugeordnet.',
    ),
  )
})

it('keeps the name and request ID on a retry while the trimmed name is unchanged', async () => {
  vi.spyOn(crypto, 'getRandomValues')
    .mockReturnValueOnce(new Uint8Array(16).fill(171))
    .mockReturnValueOnce(new Uint8Array(16).fill(205))
  const { openDialog, user, savedBodies } = renderDialog()
  const dialog = await openDialog()
  await user.click(dialog.getByRole('radio', { name: 'Neuen Vorgang anlegen' }))
  const name = dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' })
  const submit = dialog.getByRole('button', { name: 'Zuordnen' })
  expect(name).toHaveFocus()
  expect(name).toBeRequired()
  expect(name).toHaveAttribute('maxlength', '200')
  expect(submit).toBeDisabled()
  expect(
    dialog.getByText(
      'Gib den Namen ein. Der Brief und seine Zahlungen kommen in den neuen Vorgang.',
    ),
  ).toBeVisible()
  await user.type(name, 'Steggebühr')
  expect(
    dialog.getByText(
      'Der Brief und seine Zahlungen gehören dann zum Vorgang „Steggebühr“. PostFuchs markiert dabei keine Zahlung als bezahlt.',
    ),
  ).toBeVisible()
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Der Vorgang konnte nicht gespeichert werden.',
  )
  await user.type(name, ' ')
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toBeVisible()
  await user.type(name, 'Nord')
  await user.click(submit)
  expect(await dialog.findByRole('alert')).toBeVisible()
  expect(savedBodies()).toEqual([
    { title: 'Steggebühr', requestId: 'abababababababababababababababab' },
    { title: 'Steggebühr', requestId: 'abababababababababababababababab' },
    { title: 'Steggebühr Nord', requestId: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd' },
  ])
})

it('locks the dialog during removal and keeps it open when saving fails', async () => {
  let finish!: (response: Response) => void
  const { openDialog, user, savedBodies, onAssigned } = renderDialog({
    target: { currentCaseId: 71, allowRemove: true },
    save: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  })
  const dialog = await openDialog()
  const remove = dialog.getByRole('radio', { name: 'Keinem Vorgang zuordnen' })
  await user.click(remove)
  expect(
    dialog.getByText(
      'Der Brief gehört dann zu keinem Vorgang. Seine Zahlungen bleiben in ihrem bisherigen Vorgang.',
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Zuordnen' }))
  const running = dialog.getByRole('button', {
    name: 'Wird zugeordnet …',
    busy: true,
  })
  expect(running).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  expect(dialog.getByRole('searchbox')).toBeDisabled()
  expect(remove).toBeDisabled()
  await user.keyboard('{Escape}')
  // A complete outside click: the dialog would close on the click, one
  // microtask later for synthetic events.
  await act(async () => {
    fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' })
    fireEvent.click(document.body)
  })
  expect(running).toBeVisible()
  expect(savedBodies()).toEqual([{ caseId: null }])
  finish(
    Response.json(
      { message: 'Der Brief wurde inzwischen geändert.' },
      { status: 409 },
    ),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Der Brief wurde inzwischen geändert.',
  )
  expect(dialog.getByRole('button', { name: 'Zuordnen' })).toBeEnabled()
  expect(remove).toBeChecked()
  expect(onAssigned).not.toHaveBeenCalled()
})

it('shows loading and a load error, then requests fresh choices each time it opens', async () => {
  let finish!: (response: Response) => void
  const load = vi.fn(
    (): Response | Promise<Response> =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const { openDialog, user } = renderDialog({ load })
  const dialog = await openDialog()
  expect(dialog.getByRole('status')).toHaveTextContent(
    'Vorgänge werden geladen …',
  )
  finish(
    Response.json(
      { message: 'Vorgänge konnten nicht geladen werden.' },
      { status: 503 },
    ),
  )
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Vorgänge konnten nicht geladen werden.',
  )
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  load.mockReturnValue(Response.json({ cases: [harbor] }))
  const reopened = await openDialog()
  expect(
    await reopened.findByRole('radio', { name: /Hafenlaterne/u }),
  ).toBeVisible()
  await user.click(reopened.getByRole('button', { name: 'Abbrechen' }))
  load.mockReturnValue(Response.json({ cases: [fleet] }))
  const refreshed = await openDialog()
  expect(
    await refreshed.findByRole('radio', { name: /Segelplan/u }),
  ).toBeVisible()
  expect(load).toHaveBeenCalledTimes(3)
})
