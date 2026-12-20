import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@/lib/api'
import type { SharedFiles } from '@/lib/shared-files'
import { SharePage } from './share'

// The cache the service worker fills is a dependency of the page; the
// worker and this cache are tested in lib/shared-files.test.ts.
const store = vi.hoisted(() => ({
  readSharedFiles: vi.fn<() => Promise<SharedFiles | null>>(),
  removeSharedFiles: vi.fn<(keys: readonly string[]) => Promise<void>>(),
  clearSharedFiles: vi.fn(async () => {}),
}))
vi.mock('@/lib/shared-files', () => store)

const sharedAt = new Date('2026-12-20T09:30:00Z')

function shared(
  files: { key: string; file: File }[],
  extra: Partial<SharedFiles> = {},
): SharedFiles {
  return { sharedAt, files, skipped: [], text: false, failed: false, ...extra }
}

const pdf = (name: string) =>
  new File(['%PDF-1.4 erfunden'], name, { type: 'application/octet-stream' })

let uploads: { path: string; name: string | null }[]

beforeEach(() => {
  uploads = []
  store.removeSharedFiles.mockResolvedValue(undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input)
      if (path.startsWith('/api/uploads')) {
        uploads.push({
          path,
          name: new Headers(init?.headers).get('x-file-name'),
        })
        return Response.json(
          { fileName: 'brief.pdf', source: 'scan', legacy: false },
          { status: 202 },
        )
      }
      if (path === '/api/ingestion')
        return Response.json({
          working: true,
          legacyFolder: false,
          lastIngestedAt: null,
          problems: [],
          moreProblems: 0,
          rescannedInTrash: 0,
        })
      return Response.json({ message: 'Unerwartet.' }, { status: 500 })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(sessionKey, {
    account: { id: 7 },
    generation: 'sitzung-1',
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/teilen']}>
        <SharePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('shows shared files and uploads nothing without a click', async () => {
  store.readSharedFiles.mockResolvedValue(
    shared([
      { key: '/teilen/datei/0', file: pdf('Rechnung Muster.pdf') },
      { key: '/teilen/datei/1', file: new File(['Hallo'], 'notiz.txt') },
    ]),
  )
  renderPage()
  const files = await screen.findByRole('region', { name: 'Dateien' })
  expect(
    within(files)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['Rechnung Muster.pdf (PDF)', 'notiz.txt (wird nicht angenommen)'])
  expect(
    screen.getByText(/Diese Dateien kamen am .* über „Teilen“ an\./u),
  ).toBeVisible()
  expect(
    screen.getByText(
      'PostFuchs nimmt nur PDFs und Fotos an. Andere Dateien lädt PostFuchs nicht hoch.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'PDF hochladen' })).toBeEnabled()
  // Give a wrongly automatic upload time to start.
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(uploads).toEqual([])
  expect(store.removeSharedFiles).not.toHaveBeenCalled()
  expect(store.clearSharedFiles).not.toHaveBeenCalled()
})

it('uploads a shared PDF as private only to the private intake', async () => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(
    shared([{ key: '/teilen/datei/0', file: pdf('Kontoauszug.pdf') }]),
  )
  renderPage()
  const target = await screen.findByRole('combobox', { name: 'Ablegen als' })
  await user.selectOptions(target, 'Privat')
  await user.click(screen.getByRole('button', { name: 'PDF hochladen' }))
  expect(
    await screen.findByText(
      'Das PDF wurde hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(uploads).toEqual([
    { path: '/api/uploads?privat=1', name: 'Kontoauszug.pdf' },
  ])
  expect(store.removeSharedFiles).toHaveBeenCalledWith(['/teilen/datei/0'])
  await waitFor(() => expect(store.clearSharedFiles).toHaveBeenCalled())
  expect(screen.queryByRole('button', { name: 'PDF hochladen' })).toBeNull()
})

it('uploads several PDFs normally, one letter each', async () => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(
    shared([
      { key: '/teilen/datei/0', file: pdf('a.pdf') },
      { key: '/teilen/datei/1', file: pdf('b.pdf') },
    ]),
  )
  renderPage()
  await user.click(
    await screen.findByRole('button', { name: '2 PDFs hochladen' }),
  )
  expect(
    await screen.findByText(
      '2 PDFs wurden hochgeladen und erscheinen in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(uploads).toEqual([
    { path: '/api/uploads', name: 'a.pdf' },
    { path: '/api/uploads', name: 'b.pdf' },
  ])
})

it('discards shared files without uploading them', async () => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(
    shared([{ key: '/teilen/datei/0', file: pdf('fremd.pdf') }]),
  )
  renderPage()
  await user.click(await screen.findByRole('button', { name: 'Verwerfen' }))
  expect(
    await screen.findByText('Die geteilten Dateien wurden verworfen.'),
  ).toBeVisible()
  expect(store.clearSharedFiles).toHaveBeenCalledTimes(1)
  expect(uploads).toEqual([])
  expect(screen.queryByRole('button', { name: 'PDF hochladen' })).toBeNull()
})

it('explains shared text, refused files and an empty page', async () => {
  store.readSharedFiles.mockResolvedValue(
    shared([], {
      text: true,
      skipped: [
        { name: 'riesig.pdf', reason: 'too-large' },
        { name: 'brief-21.pdf', reason: 'too-many' },
      ],
    }),
  )
  renderPage()
  expect(
    await screen.findByText(
      'PostFuchs nimmt nur PDFs und Fotos an. Geteilten Text und Links speichert PostFuchs nicht.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'Zu groß und nicht übernommen: riesig.pdf. Erlaubt sind höchstens 50 MB je Datei.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'Nicht übernommen, weil es zu viele Dateien auf einmal waren: brief-21.pdf. Auf einmal gehen höchstens 20 Dateien mit zusammen 100 MB.',
    ),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: /hochladen/u })).toBeNull()

  cleanup()
  store.readSharedFiles.mockResolvedValue(null)
  renderPage()
  expect(
    await screen.findByText(
      'Gerade wartet nichts. Teile eine Rechnung oder einen Brief als PDF oder Foto aus einer anderen App mit PostFuchs.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'Zur Ablage' })).toHaveAttribute(
    'href',
    '/ablage',
  )
})
