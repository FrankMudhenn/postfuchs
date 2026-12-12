import '@testing-library/jest-dom/vitest'
import type {
  ContractSummary,
  DocumentDetail,
  DocumentListItem,
  FilterOptions,
  FolderRef,
  SenderSummary,
} from '@postfuchs/shared'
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
import { setLanguage } from '@/lib/i18n'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { documentDefaults } from '@/test-fixtures/documents'
import {
  LetterAssignmentDialog,
  type LetterAssignmentTarget,
} from './letter-assignment-dialog'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const flat: FolderRef = { id: 11, name: 'Wohnung', color: 'blau' }
const power = { id: 21, name: 'Strom' }
const letter: DocumentListItem = {
  id: 72,
  letterDate: null,
  receivedAt: '2026-11-22 08:00:00',
  docType: 'info',
  sender: { id: 31, name: 'Wombat Pegelwerk' },
  summary: null,
  originalFileName: 'pegelbrief.pdf',
  source: 'scan',
  legacy: false,
  status: 'fertig',
  qualityWarning: null,
  caseId: null,
  openPaymentId: null,
  openTaskId: null,
  openTaskDocumentId: null,
  letterState: null,
  tags: [],
  folders: [],
}
const detail: DocumentDetail = {
  ...documentDefaults(),
  id: 72,
  analysisRevision: 0,
  letterDate: null,
  letterDateState: 'eingang',
  receivedAt: '2026-11-22 08:00:00',
  docType: 'info',
  sender: { id: 31, name: 'Wombat Pegelwerk' },
  summary: null,
  originalFileName: 'pegelbrief.pdf',
  source: 'scan',
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  sentToProvider: true,
  hasPdf: true,
  pageCount: 1,
}
const oldContract: DocumentDetail['contracts'][number] = {
  id: 41,
  title: 'Altvertrag',
  category: 'sonstiges',
  providerName: 'Wombat Vertragswerk',
  endedOn: null,
}

function renderDialog({
  target = { letter },
  folders = [flat],
  filters = { senders: [], years: [], tags: [power], cases: [] },
  contracts = [],
  senders = [],
  current = detail,
  reply,
}: {
  target?: { letter: DocumentListItem } | { letters: DocumentListItem[] }
  folders?: FolderRef[]
  filters?: FilterOptions
  contracts?: ContractSummary[]
  senders?: SenderSummary[]
  current?: DocumentDetail
  reply?: (
    path: string,
    method: string,
  ) => Response | Promise<Response> | undefined
} = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input)
    if (path === '/api/folders') {
      return Response.json({
        setUp: true,
        folders: folders.map((folder, position) => ({
          ...folder,
          position,
          aiFiling: false,
          letterCount: 0,
          years: [],
        })),
        unfiled: { letterCount: 0, years: [] },
        all: { letterCount: 0, years: [] },
      })
    }
    if (path === '/api/documents/filters') return Response.json(filters)
    if (path === '/api/contracts') return Response.json(contracts)
    if (path === '/api/senders?q=strom')
      return Response.json({ items: senders, suggestionCount: 0 })
    if (path === '/api/documents/72' && init?.method === 'GET')
      return Response.json(current)
    return (
      reply?.(path, init?.method ?? 'GET') ??
      Response.json({ message: 'Unerwartete Anfrage.' }, { status: 404 })
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  function Harness() {
    const [opened, setOpened] = useState<LetterAssignmentTarget | null>(null)
    const [notice, setNotice] = useState('')
    return (
      <>
        <button
          onClick={(event) =>
            setOpened({ ...target, trigger: event.currentTarget })
          }
        >
          Zuordnen öffnen
        </button>
        <p role="status">{notice}</p>
        {opened && (
          <LetterAssignmentDialog
            target={opened}
            onClose={() => setOpened(null)}
            onSaved={({ message }) => setNotice(message)}
            restoreFocus={(trigger) => trigger.focus()}
          />
        )}
      </>
    )
  }
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  )
  const writes = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method && init.method !== 'GET')
      .map(([path, init]) => [
        String(path),
        init?.method,
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as unknown)
          : init?.body,
      ])
  return { user: userEvent.setup(), writes, fetchMock }
}

const powerTag = { ...power, origin: 'user' } as const

function contract(id: number, title: string): ContractSummary {
  return {
    id,
    title,
    category: 'sonstiges',
    provider: { id: 31, name: 'Wombat Vertragswerk' },
    contractNumber: null,
    premiumCents: null,
    premiumInterval: null,
    endDate: null,
    noticePeriod: null,
    nextPremiumChange: null,
    endedOn: null,
    documentCount: 0,
    openPaymentCount: 0,
    userFields: [],
    uncertainFields: [],
  }
}

it('focuses one search, shows every matching folder and counts hidden results by section', async () => {
  const numbers = [1, 2, 3, 4, 5, 6, 7, 8]
  const folders = numbers.map((n) => ({
    id: 50 + n,
    name: `Stromordner ${n}`,
    color: 'blau' as const,
  }))
  const tags = numbers.map((n) => ({ id: 60 + n, name: `Stromthema ${n}` }))
  const cases = numbers.map((n) => ({
    id: 70 + n,
    title: `Stromvorgang ${n}`,
    status: 'offen' as const,
    documentCount: 1,
  }))
  const contracts = numbers.map((n) => contract(80 + n, `Stromvertrag ${n}`))
  const senders: SenderSummary[] = numbers.map((n) => ({
    id: 90 + n,
    name: `Stromwerk ${n}`,
    kind: null,
    aliases: [],
    documentCount: 1,
    openPaymentCount: 0,
    lastLetterDate: null,
    suggestionCount: 0,
  }))
  const { user, fetchMock } = renderDialog({
    target: {
      letter: {
        ...letter,
        folders: [{ id: 58, name: 'Stromordner 8', color: 'blau' }],
        tags: [{ id: 68, name: 'Stromthema 8' }],
        caseId: 78,
        sender: { id: 98, name: 'Stromwerk 8' },
      },
    },
    folders: [flat, ...folders],
    contracts: [contract(40, 'Gasvertrag'), ...contracts],
    filters: {
      senders: [],
      years: [],
      tags: [{ id: 20, name: 'Gas' }, ...tags, { id: 69, name: 'Strom' }],
      cases: [
        { id: 12, title: 'Gasvorgang', status: 'offen', documentCount: 1 },
        ...cases,
      ],
    },
    senders,
    current: {
      ...detail,
      contracts: [{ ...oldContract, id: 88, title: 'Stromvertrag 8' }],
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  expect(search).toHaveFocus()
  expect(await dialog.findByRole('checkbox', { name: 'Wohnung' })).toBeVisible()
  expect(
    await dialog.findByRole('checkbox', {
      name: 'Gasvertrag – Wombat Vertragswerk',
    }),
  ).toBeVisible()
  await user.type(search, 'strom')
  expect(
    await dialog.findByRole('radio', { name: 'Stromwerk 5' }),
  ).toBeVisible()
  for (const [section, role, first, visible, total] of [
    ['Ordner', 'checkbox', 'Stromordner 8', 8, 8],
    ['Schlagworte', 'checkbox', 'Stromthema 8', 7, 7],
    ['Vorgang', 'radio', 'Stromvorgang 8', 7, 8],
    ['Verträge', 'checkbox', 'Stromvertrag 8 – Wombat Vertragswerk', 6, 6],
    ['Absender', 'radio', 'Stromwerk 8', 6, 6],
  ] as const) {
    const group = within(dialog.getByRole('group', { name: section }))
    const all = group.getAllByRole(role)
    const matches = group.getAllByRole(role, { name: /^Strom/u })
    expect(matches).toHaveLength(visible)
    expect(all).toHaveLength(total)
    expect(all[0]).toHaveAccessibleName(first)
    expect(all[0]).toBeChecked()
  }
  const tagGroup = dialog.getByRole('group', { name: 'Schlagworte' })
  const caseGroup = dialog.getByRole('group', { name: 'Vorgang' })
  const contractGroup = dialog.getByRole('group', { name: 'Verträge' })
  const senderGroup = dialog.getByRole('group', { name: 'Absender' })
  expect(tagGroup.lastElementChild).toHaveTextContent(
    '2 weitere Treffer – tipp oben ins Suchfeld',
  )
  expect(caseGroup.lastElementChild).toHaveTextContent(
    '1 weiterer Treffer – tipp oben ins Suchfeld',
  )
  expect(contractGroup.lastElementChild).toHaveTextContent(
    '2 weitere Treffer – tipp oben ins Suchfeld',
  )
  expect(senderGroup.lastElementChild).toHaveTextContent(
    '2 weitere Treffer – tipp oben ins Suchfeld',
  )
  expect(dialog.queryByText('Bis zu 6 Treffer je Abschnitt.')).toBeNull()
  expect(
    dialog.queryByRole('button', { name: /Schlagwort.*neu anlegen/u }),
  ).not.toBeInTheDocument()
  expect(
    fetchMock.mock.calls
      .filter(([path]) => String(path).startsWith('/api/senders'))
      .map(([path]) => path),
  ).toEqual(['/api/senders?q=strom'])
})

it('keeps checked and unchecked folder edits visible alongside all new matches', async () => {
  const car: FolderRef = { id: 12, name: 'Auto', color: 'blau' }
  const files = Array.from({ length: 7 }, (_, index): FolderRef => ({
    id: 50 + index,
    name: `Mappe ${index + 1}`,
    color: 'grau',
  }))
  const { user } = renderDialog({
    target: { letter: { ...letter, folders: [flat] } },
    folders: [flat, car, ...files],
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const folders = within(dialog.getByRole('group', { name: 'Ordner' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  await user.click(await folders.findByRole('checkbox', { name: 'Wohnung' }))
  await user.type(search, 'au')
  await user.click(await folders.findByRole('checkbox', { name: 'Auto' }))
  await user.clear(search)
  await user.type(search, 'mappe')

  const added = folders.getByRole('checkbox', { name: 'Auto' })
  const removed = folders.getByRole('checkbox', { name: 'Wohnung' })
  expect(added).toBeVisible()
  expect(added).toBeChecked()
  expect(removed).toBeVisible()
  expect(removed).not.toBeChecked()
  expect(folders.getAllByRole('checkbox', { name: /^Mappe /u })).toHaveLength(7)
  expect(folders.getAllByRole('checkbox')).toHaveLength(9)
  expect(folders.getByRole('checkbox', { name: 'Mappe 7' })).toBeVisible()
})

it('keeps edited tags, contracts, case and sender visible after a new search', async () => {
  const { user } = renderDialog({
    target: { letter: { ...letter, tags: [power] } },
    current: { ...detail, contracts: [oldContract] },
    contracts: [contract(42, 'Stromvertrag')],
    filters: {
      senders: [],
      tags: [power],
      years: [],
      cases: [
        { id: 22, title: 'Stromvorgang', status: 'offen', documentCount: 1 },
      ],
    },
    senders: [
      {
        id: 33,
        name: 'Stromwerk',
        kind: null,
        aliases: [],
        documentCount: 1,
        openPaymentCount: 0,
        lastLetterDate: null,
        suggestionCount: 0,
      },
    ],
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  const oldName = 'Altvertrag – Wombat Vertragswerk'
  const newName = 'Stromvertrag – Wombat Vertragswerk'
  await user.click(await dialog.findByRole('checkbox', { name: oldName }))
  await user.type(search, 'strom')
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  await user.click(dialog.getByRole('checkbox', { name: newName }))
  await user.click(dialog.getByRole('radio', { name: 'Stromvorgang' }))
  await user.click(await dialog.findByRole('radio', { name: 'Stromwerk' }))
  await user.clear(search)
  await user.type(search, 'gas')

  expect(dialog.getByRole('checkbox', { name: 'Strom' })).not.toBeChecked()
  expect(dialog.getByRole('checkbox', { name: oldName })).not.toBeChecked()
  expect(dialog.getByRole('checkbox', { name: newName })).toBeChecked()
  expect(dialog.getByRole('radio', { name: 'Stromvorgang' })).toBeChecked()
  expect(dialog.getByRole('radio', { name: 'Stromwerk' })).toBeChecked()
  expect(
    dialog.getByRole('button', { name: '+ Schlagwort „gas“ neu anlegen' }),
  ).toBeVisible()
})

it('keeps case matches in place when replacing an edited case outside the search', async () => {
  const { user } = renderDialog({
    filters: {
      senders: [],
      tags: [],
      years: [],
      cases: [
        { id: 21, title: 'Einzelfall X', status: 'offen', documentCount: 1 },
        ...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((suffix, index) => ({
          id: 22 + index,
          title: `Prüfvorgang ${suffix}`,
          status: 'offen' as const,
          documentCount: 1,
        })),
      ],
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  const cases = within(dialog.getByRole('group', { name: 'Vorgang' }))
  const labels = () =>
    cases
      .getAllByRole('radio')
      .map((radio) => radio.closest('label')?.textContent)

  await user.click(await cases.findByRole('radio', { name: 'Einzelfall X' }))
  await user.type(search, 'prüfvorgang')
  expect(cases.getByRole('radio', { name: 'Einzelfall X' })).toBeChecked()
  expect(labels()).toEqual([
    'Prüfvorgang A',
    'Prüfvorgang B',
    'Prüfvorgang C',
    'Prüfvorgang D',
    'Prüfvorgang E',
    'Prüfvorgang F',
    'Einzelfall X',
    'keiner',
  ])

  await user.click(cases.getByRole('radio', { name: 'Prüfvorgang B' }))
  expect(cases.getByRole('radio', { name: 'Prüfvorgang B' })).toBeChecked()
  expect(labels()).toEqual([
    'Prüfvorgang A',
    'Prüfvorgang B',
    'Prüfvorgang C',
    'Prüfvorgang D',
    'Prüfvorgang E',
    'Prüfvorgang F',
    'Prüfvorgang G',
    'keiner',
  ])
})

it.each([
  ['de', 'de-DE', 'Zuordnen', 'Vorgang', 'Umzug 2025 (erledigt)'],
  ['en', 'en-GB', 'Assign', 'Case', 'Umzug 2025 (done)'],
])(
  'marks a closed case in %s',
  async (language, locale, title, group, closed) => {
    const browserLanguages = vi
      .spyOn(navigator, 'languages', 'get')
      .mockReturnValue([locale])
    onTestFinished(async () => {
      browserLanguages.mockRestore()
      await setLanguage('de')
    })
    await setLanguage(language)
    const { user } = renderDialog({
      filters: {
        senders: [],
        tags: [],
        years: [],
        cases: [
          { id: 21, title: 'Umzug 2025', status: 'erledigt', documentCount: 1 },
          { id: 22, title: 'Steuer 2026', status: 'offen', documentCount: 1 },
        ],
      },
    })
    await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
    const dialog = within(screen.getByRole('dialog', { name: title }))
    const cases = within(dialog.getByRole('group', { name: group }))
    expect(await cases.findByRole('radio', { name: closed })).toBeVisible()
    expect(cases.getByRole('radio', { name: 'Steuer 2026' })).toBeVisible()
  },
)

it('keeps case and sender options in order as the arrow keys change the selection', async () => {
  const { user } = renderDialog({
    target: {
      letter: {
        ...letter,
        caseId: 51,
        sender: { id: 61, name: 'Stromwerk A' },
      },
    },
    filters: {
      years: [],
      tags: [],
      senders: [],
      cases: [
        { id: 51, title: 'Stromvorgang A', status: 'offen', documentCount: 1 },
        { id: 52, title: 'Stromvorgang B', status: 'offen', documentCount: 1 },
        { id: 53, title: 'Stromvorgang C', status: 'offen', documentCount: 1 },
      ],
    },
    senders: [
      { id: 62, name: 'Stromwerk B' },
      { id: 63, name: 'Stromwerk C' },
    ].map((sender) => ({
      ...sender,
      kind: null,
      aliases: [],
      documentCount: 1,
      openPaymentCount: 0,
      lastLetterDate: null,
      suggestionCount: 0,
    })),
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.type(
    dialog.getByRole('searchbox', { name: 'Ziele suchen' }),
    'strom',
  )

  for (const [section, first, second, third] of [
    ['Vorgang', 'Stromvorgang A', 'Stromvorgang B', 'Stromvorgang C'],
    ['Absender', 'Stromwerk A', 'Stromwerk B', 'Stromwerk C'],
  ] as const) {
    const group = within(dialog.getByRole('group', { name: section }))
    const a = await group.findByRole('radio', { name: first })
    const b = await group.findByRole('radio', { name: second })
    expect(a).toBeChecked()
    await user.click(b)
    expect(b).toBeChecked()
    const [firstOption, secondOption, thirdOption] = group.getAllByRole('radio')
    expect(firstOption).toHaveAccessibleName(first)
    expect(secondOption).toHaveAccessibleName(second)
    expect(thirdOption).toHaveAccessibleName(third)

    await user.click(a)
    expect(a).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(b).toBeChecked()
    await user.keyboard('{ArrowDown}')
    const c = group.getByRole('radio', { name: third })
    expect(c).toBeChecked()
    expect(c).toHaveFocus()
  }
})

it('sends exactly the chosen tag and folder writes', async () => {
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST')
        return Response.json({ ...detail, tags: [powerTag] })
      if (path === '/api/documents/72/folders' && method === 'POST')
        return Response.json({ ruleOffer: null })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(
    await screen.findByText('Zugeordnet: Ordner Wohnung, Schlagwort Strom.'),
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['/api/documents/72/tags', 'POST', { tagId: 21 }],
    ['/api/documents/72/folders', 'POST', { folderIds: [11] }],
  ])
})

it('keeps the dialog open without saving when Enter is pressed in the target search', async () => {
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/folders' && method === 'POST')
        return Response.json({ ruleOffer: null })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const panel = screen.getByRole('dialog', { name: 'Zuordnen' })
  const dialog = within(panel)
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  await user.type(search, 'strom{Enter}')

  expect(writes()).toEqual([])
  expect(panel).toBeVisible()
  expect(search).toHaveValue('strom')
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  await waitFor(() => expect(panel).not.toBeInTheDocument())
  expect(writes()).toEqual([
    ['/api/documents/72/folders', 'POST', { folderIds: [11] }],
  ])
})

it('sends one folder write when Übernehmen is double-clicked', async () => {
  const response = Promise.withResolvers<Response>()
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/folders' && method === 'POST')
        return response.promise
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  await user.dblClick(dialog.getByRole('button', { name: 'Übernehmen' }))
  const saving = await dialog.findByRole('button', {
    name: 'Wird gespeichert …',
  })
  expect(writes()).toHaveLength(1)
  expect(saving).toBeDisabled()
  expect(saving).toHaveAttribute('aria-busy', 'true')
  expect(within(saving).getByText('Wird gespeichert …')).toBeVisible()
  expect(dialog.getByRole('searchbox', { name: 'Ziele suchen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Zuordnen' })).toBeVisible()

  response.resolve(Response.json({ ruleOffer: null }))
  expect(await screen.findByText('Zugeordnet: Ordner Wohnung.')).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(writes()).toEqual([
    ['/api/documents/72/folders', 'POST', { folderIds: [11] }],
  ])
})

it('aborts assignment offline without a write and allows cancelling', async () => {
  const { user, writes } = renderDialog()
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const panel = screen.getByRole('dialog', { name: 'Zuordnen' })
  const dialog = within(panel)
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Ordner Wohnung zuordnen: Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(writes()).toEqual([])
  expect(dialog.getByRole('button', { name: 'Übernehmen' })).toBeEnabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeEnabled()
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(panel).not.toBeInTheDocument()
})

it('keeps a saved assignment and skips the next write when the connection drops', async () => {
  const first = Promise.withResolvers<Response>()
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST')
        return first.promise
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  await waitFor(() => expect(writes()).toHaveLength(1))
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  first.resolve(Response.json({ ...detail, tags: [powerTag] }))

  const alert = await dialog.findByRole('alert')
  expect(alert).toHaveTextContent('Zugeordnet: Schlagwort Strom.')
  expect(alert).toHaveTextContent(
    'Ordner Wohnung zuordnen: Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(writes()).toEqual([['/api/documents/72/tags', 'POST', { tagId: 21 }]])
  expect(dialog.getByRole('button', { name: 'Übernehmen' })).toBeEnabled()
})

it.each(['Übernehmen', 'Abbrechen', 'Escape'])(
  'closes on %s without sending unwanted writes',
  async (action) => {
    const { user, writes } = renderDialog({
      target: { letter: { ...letter, folders: [flat], tags: [power] } },
      current: { ...detail, contracts: [oldContract] },
    })
    const opener = screen.getByRole('button', { name: 'Zuordnen öffnen' })
    await user.click(opener)
    const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
    const folder = await dialog.findByRole('checkbox', { name: 'Wohnung' })
    expect(folder).toBeChecked()
    expect(dialog.getByRole('checkbox', { name: 'Strom' })).toBeChecked()
    expect(
      await dialog.findByRole('checkbox', {
        name: 'Altvertrag – Wombat Vertragswerk',
      }),
    ).toBeChecked()
    if (action !== 'Übernehmen') await user.click(folder)
    if (action === 'Escape') await user.keyboard('{Escape}')
    else await user.click(dialog.getByRole('button', { name: action }))
    await waitFor(() => expect(opener).toHaveFocus())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(writes()).toEqual([])
  },
)

it('reports a partial failure and retries only the outstanding write', async () => {
  let attempts = 0
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST') {
        attempts += 1
        return attempts === 1
          ? Response.json(
              { message: 'Schlagwort ist gerade gesperrt.' },
              { status: 409 },
            )
          : Response.json({ ...detail, tags: [powerTag] })
      }
      if (path === '/api/documents/72/folders' && method === 'POST')
        return Response.json({ ruleOffer: null })
      if (path === '/api/documents/72/case' && method === 'PUT')
        return Response.json({
          ...detail,
          case: {
            id: 17,
            title: 'Pegelprobe',
            status: 'offen',
            documentCount: 1,
            documents: [],
          },
        })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const modal = screen.getByRole('dialog', { name: 'Zuordnen' })
  const dialog = within(modal)
  await user.click(await dialog.findByRole('checkbox', { name: 'Wohnung' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  await user.click(
    dialog.getByRole('button', { name: '+ Vorgang neu anlegen' }),
  )
  await user.type(
    dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' }),
    'Pegelprobe',
  )
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  const alert = within(await dialog.findByRole('alert'))
  expect(modal).toBeVisible()
  expect(
    alert.getByText('Zugeordnet: Ordner Wohnung, Vorgang Pegelprobe.'),
  ).toBeVisible()
  expect(
    alert.getByText(
      'Schlagwort Strom zuordnen: Schlagwort ist gerade gesperrt.',
    ),
  ).toBeVisible()
  await user.type(
    dialog.getByRole('searchbox', { name: 'Ziele suchen' }),
    'gas',
  )
  expect(dialog.getByRole('radio', { name: 'Pegelprobe' })).toBeChecked()
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(
    await screen.findByText(
      'Zugeordnet: Ordner Wohnung, Schlagwort Strom, Vorgang Pegelprobe.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/tags', 'POST', { tagId: 21 }],
    [
      '/api/documents/72/case',
      'PUT',
      {
        title: 'Pegelprobe',
        requestId: expect.stringMatching(/^[a-f0-9]{32}$/u),
      },
    ],
    ['/api/documents/72/folders', 'POST', { folderIds: [11] }],
    ['/api/documents/72/tags', 'POST', { tagId: 21 }],
  ])
})

it('keeps the rule assignments from a sender change when a tag write fails', async () => {
  const { user, writes } = renderDialog({
    target: { letter: { ...letter, folders: [flat] } },
    folders: [flat, { id: 12, name: 'B', color: 'grau' }],
    senders: [
      {
        id: 33,
        name: 'Stromwerk',
        kind: null,
        aliases: [],
        documentCount: 1,
        openPaymentCount: 0,
        lastLetterDate: null,
        suggestionCount: 0,
      },
    ],
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST')
        return Response.json(
          { message: 'Schlagwort ist gerade gesperrt.' },
          { status: 409 },
        )
      if (path === '/api/documents/72' && method === 'PATCH')
        return Response.json({
          ...detail,
          sender: { id: 33, name: 'Stromwerk' },
          folders: [
            {
              id: 12,
              name: 'B',
              color: 'grau',
              filedBy: 'rule',
              rule: {
                id: 15,
                label: 'Stromwerk nach B',
                kind: 'sender',
                value: 'Stromwerk',
              },
            },
          ],
          tags: [{ id: 22, name: 'Versorgung', origin: 'user' }],
          case: {
            id: 52,
            title: 'Wintervorgang',
            status: 'offen',
            documentCount: 1,
            documents: [],
          },
        } satisfies DocumentDetail)
      if (path === '/api/documents/72/folders' && method === 'POST')
        return Response.json({ ruleOffer: null })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  expect(await dialog.findByRole('checkbox', { name: 'Wohnung' })).toBeChecked()
  await user.click(dialog.getByRole('checkbox', { name: 'B' }))
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  await user.type(search, 'strom')
  await user.click(await dialog.findByRole('radio', { name: 'Stromwerk' }))
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  const alert = within(await dialog.findByRole('alert'))
  expect(writes()).toEqual([
    ['/api/documents/72/tags', 'POST', { tagId: 21 }],
    ['/api/documents/72', 'PATCH', { senderId: 33 }],
  ])
  expect(alert.getByText('Zugeordnet: Absender Stromwerk.')).toBeVisible()
  expect(
    alert.getByText(
      'Schlagwort Strom zuordnen: Schlagwort ist gerade gesperrt.',
    ),
  ).toBeVisible()
  await user.clear(search)
  expect(dialog.getByRole('checkbox', { name: 'B' })).toBeChecked()
  expect(dialog.getByRole('checkbox', { name: 'Wohnung' })).not.toBeChecked()
  expect(dialog.getByRole('checkbox', { name: 'Versorgung' })).toBeChecked()
  expect(dialog.getByRole('radio', { name: 'Wintervorgang' })).toBeChecked()
})

it('creates a tag and a case from the search only on submit', async () => {
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST')
        return Response.json({
          ...detail,
          tags: [{ id: 33, name: 'Wasserstand', origin: 'user' }],
        })
      if (path === '/api/documents/72/case' && method === 'PUT')
        return Response.json({
          ...detail,
          tags: [{ id: 33, name: 'Wasserstand', origin: 'user' }],
          case: {
            id: 17,
            title: 'Wasserstand',
            status: 'offen',
            documentCount: 1,
            documents: [],
          },
        })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await dialog.findByRole('checkbox', { name: 'Strom' })
  await user.type(
    dialog.getByRole('searchbox', { name: 'Ziele suchen' }),
    'Wasserstand',
  )
  expect(
    within(dialog.getByRole('group', { name: 'Ordner' })).getByText(
      'kein Treffer',
    ),
  ).toBeVisible()
  await user.click(
    dialog.getByRole('button', {
      name: '+ Schlagwort „Wasserstand“ neu anlegen',
    }),
  )
  expect(dialog.getByRole('checkbox', { name: 'Wasserstand' })).toBeChecked()
  await user.click(
    dialog.getByRole('button', { name: '+ Vorgang neu anlegen' }),
  )
  const name = dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' })
  expect(name).toHaveValue('Wasserstand')
  expect(name).toHaveFocus()
  expect(writes()).toEqual([])
  await user.keyboard('{Enter}')
  expect(
    await screen.findByText(
      'Zugeordnet: Schlagwort Wasserstand, Vorgang Wasserstand.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/tags', 'POST', { newName: 'Wasserstand' }],
    [
      '/api/documents/72/case',
      'PUT',
      {
        title: 'Wasserstand',
        requestId: expect.stringMatching(/^[a-f0-9]{32}$/u),
      },
    ],
  ])
})

it('reuses a failed case request ID until the new case name changes', async () => {
  const firstResponse = Promise.withResolvers<Response>()
  let attempts = 0
  const { user, writes } = renderDialog({
    reply: (path, method) => {
      if (path !== '/api/documents/72/case' || method !== 'PUT') return
      attempts += 1
      if (attempts === 1) return firstResponse.promise
      if (attempts === 2) throw new TypeError('Network error')
      return Response.json({
        ...detail,
        case: {
          id: 17,
          title: 'Pegelbericht',
          status: 'offen',
          documentCount: 1,
          documents: [],
        },
      })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  await user.click(
    dialog.getByRole('button', { name: '+ Vorgang neu anlegen' }),
  )
  const name = dialog.getByRole('textbox', { name: 'Name des neuen Vorgangs' })
  const submit = dialog.getByRole('button', { name: 'Übernehmen' })
  await user.type(name, 'Pegelprobe')
  await user.click(submit)
  await waitFor(() => expect(writes()).toHaveLength(1))
  expect(submit).toBeDisabled()
  firstResponse.reject(new TypeError('Network error'))
  expect(await dialog.findByRole('alert')).toHaveTextContent(
    'Vorgang Pegelprobe zuordnen: Die Anfrage konnte nicht verarbeitet werden.',
  )

  await user.type(name, ' ')
  expect(name).toHaveValue('Pegelprobe ')
  await user.click(submit)
  await waitFor(() => {
    expect(writes()).toHaveLength(2)
    expect(submit).toBeEnabled()
  })
  await user.clear(name)
  await user.type(name, 'Pegelbericht')
  await user.click(submit)
  expect(
    await screen.findByText('Zugeordnet: Vorgang Pegelbericht.'),
  ).toBeVisible()

  const caseWrites = writes()
  const requestId = expect.stringMatching(/^[a-f0-9]{32}$/u)
  expect(caseWrites).toEqual([
    ['/api/documents/72/case', 'PUT', { title: 'Pegelprobe', requestId }],
    ['/api/documents/72/case', 'PUT', { title: 'Pegelprobe', requestId }],
    ['/api/documents/72/case', 'PUT', { title: 'Pegelbericht', requestId }],
  ])
  const [first, repeated, renamed] = caseWrites.map(
    ([, , body]) => (body as { requestId: string }).requestId,
  )
  expect(repeated).toBe(first)
  expect(renamed).not.toBe(first)
})

it('offers a new tag for a partial match and suppresses exact matches', async () => {
  const { user } = renderDialog({
    filters: {
      years: [],
      cases: [],
      senders: [],
      tags: [
        { id: 51, name: 'Stromkosten Abschlag' },
        { id: 52, name: 'Stromkosten Altbestand' },
        { id: 53, name: 'Stromkosten Bonus' },
        { id: 54, name: 'Stromkosten Dauerauftrag' },
        { id: 55, name: 'Stromkosten Erstattung' },
        { id: 56, name: 'Stromkosten Grundpreis' },
        { id: 57, name: 'Stromkosten' },
      ],
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const search = dialog.getByRole('searchbox', { name: 'Ziele suchen' })
  await user.type(search, 'Strom')
  const create = await dialog.findByRole('button', {
    name: '+ Schlagwort „Strom“ neu anlegen',
  })
  expect(create).toBeVisible()
  await user.click(create)
  expect(dialog.getByRole('checkbox', { name: 'Strom' })).toBeChecked()
  await user.clear(search)
  await user.type(search, ' strom ')
  expect(
    dialog.queryByRole('button', { name: '+ Schlagwort „strom“ neu anlegen' }),
  ).not.toBeInTheDocument()
  await user.clear(search)
  await user.type(search, ' stromkosten ')
  expect(
    dialog.queryByRole('checkbox', { name: /^Stromkosten$/u }),
  ).not.toBeInTheDocument()
  expect(
    dialog.queryByRole('button', {
      name: '+ Schlagwort „stromkosten“ neu anlegen',
    }),
  ).not.toBeInTheDocument()
})

const endedContract = {
  ...oldContract,
  id: 43,
  title: 'Ruhestrom',
  endedOn: '2026-10-31',
}

it('adds a third contract without changing the existing links', async () => {
  const { user, writes } = renderDialog({
    current: { ...detail, contracts: [oldContract, endedContract] },
    contracts: [contract(42, 'Neuvertrag')],
    reply: (path, method) => {
      const newLink = { ...oldContract, id: 42, title: 'Neuvertrag' }
      if (path === '/api/documents/72/contracts/42' && method === 'PUT')
        return Response.json({
          ...detail,
          contracts: [oldContract, endedContract, newLink],
        })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const group = within(dialog.getByRole('group', { name: 'Verträge' }))
  const added = await group.findByRole('checkbox', {
    name: 'Neuvertrag – Wombat Vertragswerk',
  })
  const checkboxes = group.getAllByRole('checkbox')
  expect(checkboxes).toHaveLength(3)
  expect(checkboxes[0]).toHaveAccessibleName('Altvertrag – Wombat Vertragswerk')
  expect(checkboxes[0]).toBeChecked()
  expect(checkboxes[1]).toHaveAccessibleName('Ruhestrom – Wombat Vertragswerk')
  expect(checkboxes[1]).toBeChecked()
  expect(group.queryByRole('radio')).not.toBeInTheDocument()
  expect(added).not.toBeChecked()
  await user.click(added)
  expect(group.getAllByRole('checkbox', { checked: true })).toHaveLength(3)
  expect(writes()).toEqual([])
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(
    await screen.findByText('Zugeordnet: Vertrag Neuvertrag.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/contracts/42', 'PUT', undefined],
  ])
})

it('detaches only the deselected contract, including an ended contract', async () => {
  const { user, writes } = renderDialog({
    current: { ...detail, contracts: [endedContract, oldContract] },
    contracts: [
      { ...contract(43, 'Ruhestrom'), endedOn: '2026-10-31' },
      { ...contract(44, 'Stillvertrag'), endedOn: '2026-11-01' },
      contract(42, 'Neuvertrag'),
    ],
    reply: (path, method) => {
      if (path === '/api/documents/72/contracts/43' && method === 'DELETE')
        return Response.json({ ...detail, contracts: [oldContract] })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const group = within(dialog.getByRole('group', { name: 'Verträge' }))
  const ended = await group.findByRole('checkbox', {
    name: 'Ruhestrom – Wombat Vertragswerk',
  })
  const retained = group.getByRole('checkbox', {
    name: 'Altvertrag – Wombat Vertragswerk',
  })
  expect(ended).toBeChecked()
  expect(retained).toBeChecked()
  const available = await group.findByRole('checkbox', {
    name: 'Neuvertrag – Wombat Vertragswerk',
  })
  expect(
    group.queryByRole('checkbox', { name: /Stillvertrag/u }),
  ).not.toBeInTheDocument()
  await user.click(ended)
  expect(ended).not.toBeChecked()
  expect(retained).toBeChecked()
  await user.click(available)
  await user.click(available)
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(await screen.findByText('Entfernt: Vertrag Ruhestrom.')).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/contracts/43', 'DELETE', undefined],
  ])
})

it('keeps only the unsuccessful contract change pending after a partial save', async () => {
  let attempts = 0
  const { user, writes } = renderDialog({
    current: { ...detail, contracts: [oldContract] },
    contracts: [contract(42, 'Neuvertrag'), contract(44, 'Weitervertrag')],
    reply: (path, method) => {
      const newLink = { ...oldContract, id: 42, title: 'Neuvertrag' }
      const nextLink = { ...oldContract, id: 44, title: 'Weitervertrag' }
      if (path === '/api/documents/72/contracts/42' && method === 'PUT')
        return Response.json({ ...detail, contracts: [oldContract, newLink] })
      if (path === '/api/documents/72/contracts/44' && method === 'PUT') {
        attempts += 1
        return attempts === 1
          ? Response.json(
              { message: 'Bitte versuche es erneut.' },
              { status: 409 },
            )
          : Response.json({
              ...detail,
              contracts: [oldContract, newLink, nextLink],
            })
      }
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
  const added = await dialog.findByRole('checkbox', {
    name: 'Neuvertrag – Wombat Vertragswerk',
  })
  const pending = dialog.getByRole('checkbox', {
    name: 'Weitervertrag – Wombat Vertragswerk',
  })
  await user.click(added)
  await user.click(pending)
  await user.type(
    dialog.getByRole('searchbox', { name: 'Ziele suchen' }),
    'Altvertrag',
  )
  expect(added).toBeVisible()
  expect(added).toBeChecked()
  expect(pending).toBeVisible()
  expect(pending).toBeChecked()
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  const alert = within(await dialog.findByRole('alert'))
  expect(alert.getByText('Zugeordnet: Vertrag Neuvertrag.')).toBeVisible()
  expect(
    alert.getByText(
      'Vertrag Weitervertrag zuordnen: Bitte versuche es erneut.',
    ),
  ).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(
    await screen.findByText(
      'Zugeordnet: Vertrag Neuvertrag, Vertrag Weitervertrag.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/contracts/42', 'PUT', undefined],
    ['/api/documents/72/contracts/44', 'PUT', undefined],
    ['/api/documents/72/contracts/44', 'PUT', undefined],
  ])
})

it.each([
  {
    toggleCount: 1,
    expected: [
      ['/api/documents/73/tags', 'POST', { tagId: 21 }],
      ['/api/folders/file', 'POST', { documentIds: [73, 74], folderIds: [11] }],
    ],
  },
  {
    toggleCount: 2,
    expected: [
      ['/api/documents/72/tags/21?ifKind=tag', 'DELETE', undefined],
      ['/api/documents/74/tags/21?ifKind=tag', 'DELETE', undefined],
      ['/api/documents/72/folders/11', 'DELETE', undefined],
      ['/api/documents/74/folders/11', 'DELETE', undefined],
    ],
  },
])(
  'changes mixed choices only for affected letters after $toggleCount toggles',
  async ({ toggleCount, expected }) => {
    const { user, writes, fetchMock } = renderDialog({
      target: {
        letters: [
          { ...letter, tags: [power], folders: [flat] },
          { ...letter, id: 73, originalFileName: 'pegelliste.pdf' },
          { ...letter, id: 74, originalFileName: 'stand.pdf', tags: [power] },
        ],
      },
      reply: (path, method) => {
        if (path === '/api/documents/73/tags' && method === 'POST')
          return Response.json({ ...detail, id: 73, tags: [powerTag] })
        if (path === '/api/folders/file' && method === 'POST')
          return Response.json({ filed: 1 })
        if (
          path === '/api/documents/72/tags/21?ifKind=tag' &&
          method === 'DELETE'
        )
          return Response.json({
            ...detail,
            folders: [{ ...flat, filedBy: 'user', rule: null }],
          })
        // A filing rule puts #74 in the folder as the tag is removed.
        if (
          path === '/api/documents/74/tags/21?ifKind=tag' &&
          method === 'DELETE'
        )
          return Response.json({
            ...detail,
            id: 74,
            folders: [
              {
                ...flat,
                filedBy: 'rule',
                rule: { id: 15, label: 'Pegelwerk nach Wohnung' },
              },
            ],
          })
        if (path.endsWith('/folders/11') && method === 'DELETE')
          return new Response(null, { status: 204 })
      },
    })
    await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Zuordnen' }))
    expect(dialog.getAllByRole('group')).toHaveLength(2)
    expect(dialog.getByRole('group', { name: 'Ordner' })).toBeVisible()
    expect(dialog.getByRole('group', { name: 'Schlagworte' })).toBeVisible()
    expect(dialog.queryByRole('radio')).not.toBeInTheDocument()
    const folder = await dialog.findByRole('checkbox', { name: 'Wohnung' })
    const tag = await dialog.findByRole('checkbox', { name: 'Strom' })
    expect(folder).toHaveAttribute('aria-checked', 'mixed')
    expect(tag).toBePartiallyChecked()
    for (let click = 0; click < toggleCount; click += 1) {
      await user.click(folder)
      await user.click(tag)
    }
    await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(writes()).toEqual(expected)
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/contracts',
      expect.anything(),
    )
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/documents/72',
      expect.anything(),
    )
  },
)

it('only offers removal for a private keyword that has become a folder', async () => {
  const { user, writes } = renderDialog({
    target: {
      letters: [
        { ...letter, source: 'privat', tags: [{ id: 11, name: 'Wohnung' }] },
        { ...letter, id: 73 },
      ],
    },
    reply: (path, method) => {
      if (
        path === '/api/documents/72/tags/11?ifKind=tag' &&
        method === 'DELETE'
      )
        return Response.json(detail)
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog'))
  const tags = within(dialog.getByRole('group', { name: 'Schlagworte' }))
  const remove = await tags.findByRole('checkbox', {
    name: 'Schlagwort Wohnung entfernen',
  })
  expect(tags.queryByRole('checkbox', { name: 'Wohnung' })).toBeNull()
  expect(dialog.getByRole('checkbox', { name: 'Wohnung' })).not.toBeChecked()
  await user.click(remove)
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  expect(await screen.findByText('Entfernt: Schlagwort Wohnung.')).toBeVisible()
  expect(writes()).toEqual([
    ['/api/documents/72/tags/11?ifKind=tag', 'DELETE', undefined],
  ])
})

it('assigns the visible namesake of a former keyword and removes every spelling', async () => {
  const { user, writes } = renderDialog({
    target: {
      letters: [
        {
          ...letter,
          source: 'privat',
          tags: [{ id: 11, name: 'Wohnung' }, { id: 32, name: 'STROM' }, power],
        },
        { ...letter, id: 73 },
      ],
    },
    filters: {
      senders: [],
      years: [],
      cases: [],
      tags: [power, { id: 31, name: 'wohnung' }, { id: 32, name: 'STROM' }],
    },
    reply: (path, method) => {
      if (path === '/api/documents/73/tags' && method === 'POST')
        return Response.json({
          ...detail,
          id: 73,
          tags: [{ id: 31, name: 'wohnung', origin: 'user' }],
        })
      if (method === 'DELETE') return Response.json(detail)
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog'))
  const tags = within(dialog.getByRole('group', { name: 'Schlagworte' }))
  const tag = await tags.findByRole('checkbox', { name: 'wohnung' })
  expect(tag).toBePartiallyChecked()
  await user.click(tag)
  const powerChoice = tags.getByRole('checkbox', { name: 'STROM' })
  await user.click(powerChoice)
  await user.click(powerChoice)
  await user.click(dialog.getByRole('button', { name: 'Übernehmen' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(writes()).toEqual([
    ['/api/documents/73/tags', 'POST', { tagId: 31 }],
    ['/api/documents/72/tags/32?ifKind=tag', 'DELETE', undefined],
    ['/api/documents/72/tags/21?ifKind=tag', 'DELETE', undefined],
  ])
})

it('retries only the failed tag ID when a namesake is removed after a folder conversion', async () => {
  const variant = { id: 32, name: 'STROM' }
  const { user, writes } = renderDialog({
    target: {
      letters: [
        { ...letter, tags: [power, variant] },
        { ...letter, id: 73, originalFileName: 'zweiter.pdf', tags: [variant] },
      ],
    },
    reply: (path, method) => {
      if (method !== 'DELETE') return
      if (path === '/api/documents/72/tags/21?ifKind=tag')
        return Response.json({ code: 'tag-unavailable' }, { status: 409 })
      if (path === '/api/documents/72/tags/32?ifKind=tag')
        return Response.json({
          ...detail,
          folders: [
            {
              id: 21,
              name: 'Strom',
              color: 'blau',
              filedBy: 'user',
              rule: null,
            },
          ],
          tags: [{ id: 44, name: 'strom', origin: 'user' }],
        })
      if (path === '/api/documents/73/tags/32?ifKind=tag')
        return Response.json({ ...detail, id: 73 })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog'))
  await user.click(await dialog.findByRole('checkbox', { name: 'Strom' }))
  const apply = dialog.getByRole('button', { name: 'Übernehmen' })
  await user.click(apply)
  const alert = await dialog.findByRole('alert')
  expect(alert).toHaveTextContent(
    'bei „pegelbrief.pdf“ entfernen: Dieses Schlagwort ist nicht mehr verfügbar.',
  )
  await user.click(apply)
  await waitFor(() => expect(writes()).toHaveLength(4))
  expect(writes()).toEqual([
    ['/api/documents/72/tags/21?ifKind=tag', 'DELETE', undefined],
    ['/api/documents/72/tags/32?ifKind=tag', 'DELETE', undefined],
    ['/api/documents/73/tags/32?ifKind=tag', 'DELETE', undefined],
    ['/api/documents/72/tags/21?ifKind=tag', 'DELETE', undefined],
  ])
})

it('keeps the ID of a long tag across a partial failure even when a namesake replaces it', async () => {
  const name = 'A'.repeat(350)
  const filters = {
    senders: [],
    years: [],
    cases: [],
    tags: [{ id: 22, name }],
  }
  const { user, writes } = renderDialog({
    target: {
      letters: [letter, { ...letter, id: 73, originalFileName: 'zweiter.pdf' }],
    },
    filters,
    reply: (path, method) => {
      if (path === '/api/documents/72/tags' && method === 'POST') {
        filters.tags = [{ id: 23, name }]
        return Response.json({
          ...detail,
          tags: [{ id: 22, name, origin: 'user' }],
        })
      }
      if (path === '/api/documents/73/tags' && method === 'POST')
        return Response.json({ code: 'tag-unavailable' }, { status: 409 })
    },
  })
  await user.click(screen.getByRole('button', { name: 'Zuordnen öffnen' }))
  const dialog = within(screen.getByRole('dialog'))
  await user.click(await dialog.findByRole('checkbox', { name }))
  const apply = dialog.getByRole('button', { name: 'Übernehmen' })
  await user.click(apply)
  const alert = await dialog.findByRole('alert')
  expect(alert).toHaveTextContent('bei „zweiter.pdf“')
  expect(alert).toHaveTextContent('Dieses Schlagwort ist nicht mehr verfügbar.')
  await user.click(apply)
  await waitFor(() => expect(writes()).toHaveLength(3))
  expect(writes()).toEqual([
    ['/api/documents/72/tags', 'POST', { tagId: 22 }],
    ['/api/documents/73/tags', 'POST', { tagId: 22 }],
    ['/api/documents/73/tags', 'POST', { tagId: 22 }],
  ])
})
