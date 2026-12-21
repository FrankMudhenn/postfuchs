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
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { sessionKey } from '@/lib/api'
import type { SharedFiles } from '@/lib/shared-files'
import { SharePage } from './share'

// The cache the service worker fills is a dependency of the page; the
// worker and this cache are tested in lib/shared-files.test.ts.
const store = vi.hoisted(() => ({
  readSharedFiles: vi.fn<() => Promise<SharedFiles | null>>(),
  removeSharedFiles:
    vi.fn<(id: string, keys: readonly string[]) => Promise<boolean>>(),
  clearSharedFiles: vi.fn<(id?: string) => Promise<boolean>>(),
  sharedFilesId: vi.fn<() => Promise<string | null>>(),
}))
vi.mock('@/lib/shared-files', () => store)

// The photo dialog is a dependency with its own tests; this stand-in shows
// what the page hands it and uploads all photos but the first.
const photosUi = vi.hoisted(() => ({
  photoPages: vi.fn(async (files: File[]) => ({
    pages: files.map((file, index) => ({
      id: String(index),
      file,
      format: 'png' as const,
      rotation: 0 as const,
      url: `blob:foto-${index}`,
    })),
    problems: [] as string[],
  })),
}))
vi.mock('@/components/photo-upload', () => ({
  photoPages: photosUi.photoPages,
  PhotoUploadDialog: ({
    initial,
    intake,
    onUploaded,
    onClose,
  }: {
    initial: { pages: { file: File }[] }
    intake: string
    onUploaded: (count: number, files: readonly File[]) => void
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="Fotos als Brief hochladen">
      <p>Ziel: {intake}</p>
      <p>Seiten: {initial.pages.map(({ file }) => file.name).join(', ')}</p>
      <button
        onClick={() => {
          const sent = initial.pages.slice(1).map(({ file }) => file)
          onUploaded(sent.length, sent)
          onClose()
        }}
      >
        Ohne das erste Foto hochladen
      </button>
    </div>
  ),
}))

const sharedAt = new Date('2026-12-20T09:30:00Z')

function shared(
  files: { key: string; file: File }[],
  extra: Partial<SharedFiles> = {},
): SharedFiles {
  return {
    id: 'teilen-1',
    sharedAt,
    files,
    skipped: [],
    text: false,
    failed: false,
    ...extra,
  }
}

const pdf = (name: string) =>
  new File(['%PDF-1.4 erfunden'], name, { type: 'application/octet-stream' })

let uploads: { path: string; name: string | null }[]

beforeEach(() => {
  uploads = []
  store.removeSharedFiles.mockResolvedValue(true)
  store.clearSharedFiles.mockResolvedValue(true)
  store.sharedFilesId.mockResolvedValue('teilen-1')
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
  return render(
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
  expect(store.removeSharedFiles).toHaveBeenCalledWith('teilen-1', [
    '/teilen/datei/0',
  ])
  await waitFor(() =>
    expect(store.clearSharedFiles).toHaveBeenCalledWith('teilen-1'),
  )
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
  expect(store.clearSharedFiles).toHaveBeenCalledWith('teilen-1')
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

const photo = (name: string) =>
  new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    name,
    { type: 'image/png' },
  )

it('hands shared photos to the photo dialog as private and forgets only those sent', async () => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(
    shared([
      { key: '/teilen/datei/0', file: photo('seite-1.png') },
      { key: '/teilen/datei/1', file: photo('seite-2.png') },
    ]),
  )
  renderPage()
  await user.selectOptions(
    await screen.findByRole('combobox', { name: 'Ablegen als' }),
    'Privat',
  )
  await user.click(
    screen.getByRole('button', { name: '2 Fotos als Brief hochladen …' }),
  )
  const dialog = await screen.findByRole('dialog', {
    name: 'Fotos als Brief hochladen',
  })
  expect(within(dialog).getByText('Ziel: privat')).toBeVisible()
  expect(
    within(dialog).getByText('Seiten: seite-1.png, seite-2.png'),
  ).toBeVisible()
  await user.click(
    within(dialog).getByRole('button', {
      name: 'Ohne das erste Foto hochladen',
    }),
  )
  expect(
    await screen.findByText(
      'Das Foto wurde als Brief hochgeladen und erscheint in Kürze in der Ablage.',
    ),
  ).toBeVisible()
  expect(store.removeSharedFiles).toHaveBeenCalledWith('teilen-1', [
    '/teilen/datei/1',
  ])
  // The photo taken out in the dialog still waits here.
  expect(
    within(screen.getByRole('region', { name: 'Dateien' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['seite-1.png (Foto)'])
  expect(store.clearSharedFiles).not.toHaveBeenCalled()
  expect(uploads).toEqual([])
})

it('locks the page while photos are prepared and drops them when it is left', async () => {
  const user = userEvent.setup()
  const revoke = vi.fn()
  const original = URL.revokeObjectURL
  URL.revokeObjectURL = revoke
  onTestFinished(() => {
    URL.revokeObjectURL = original
  })
  const prepared = Promise.withResolvers<void>()
  photosUi.photoPages.mockImplementationOnce(async (files: File[]) => {
    await prepared.promise
    return {
      pages: files.map((file, index) => ({
        id: String(index),
        file,
        format: 'png' as const,
        rotation: 0 as const,
        url: `blob:foto-${index}`,
      })),
      problems: [],
    }
  })
  store.readSharedFiles.mockResolvedValue(
    shared([{ key: '/teilen/datei/0', file: photo('seite-1.png') }]),
  )
  const { unmount } = renderPage()
  const open = await screen.findByRole('button', {
    name: 'Foto als Brief hochladen …',
  })
  await user.click(open)
  await waitFor(() => expect(open).toBeDisabled())
  expect(screen.getByRole('button', { name: 'Verwerfen' })).toBeDisabled()
  await user.click(open)
  expect(photosUi.photoPages).toHaveBeenCalledTimes(1)

  unmount()
  prepared.resolve()
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:foto-0'))
})

it('uploads nothing and shows the new share if another arrived meanwhile', async () => {
  const user = userEvent.setup()
  store.readSharedFiles
    .mockResolvedValueOnce(
      shared([{ key: '/teilen/datei/0', file: pdf('alt.pdf') }]),
    )
    .mockResolvedValueOnce(
      shared([{ key: '/teilen/datei/0', file: pdf('neu.pdf') }], {
        id: 'teilen-2',
      }),
    )
  store.sharedFilesId.mockResolvedValue('teilen-2')
  renderPage()
  await user.click(await screen.findByRole('button', { name: 'PDF hochladen' }))
  expect(
    await screen.findByText(
      'Inzwischen wurde etwas Neues geteilt. Hier steht jetzt das Neue.',
    ),
  ).toBeVisible()
  expect(await screen.findByText('neu.pdf', { exact: false })).toBeVisible()
  expect(uploads).toEqual([])
  expect(store.removeSharedFiles).not.toHaveBeenCalled()
})

it('keeps a newer share when discarding the one shown', async () => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(
    shared([{ key: '/teilen/datei/0', file: pdf('alt.pdf') }]),
  )
  store.clearSharedFiles.mockResolvedValue(false)
  renderPage()
  await user.click(await screen.findByRole('button', { name: 'Verwerfen' }))
  expect(
    await screen.findByText(
      'Inzwischen wurde etwas Neues geteilt. Hier steht jetzt das Neue.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByText('Die geteilten Dateien wurden verworfen.'),
  ).toBeNull()
  expect(store.clearSharedFiles).toHaveBeenCalledWith('teilen-1')
})

it.each([
  [
    'a failed share',
    shared([], { failed: true }),
    'Das Teilen hat nicht geklappt. Versuch es noch einmal.',
  ],
  [
    'only text',
    shared([], { text: true }),
    'PostFuchs nimmt nur PDFs und Fotos an. Geteilten Text und Links speichert PostFuchs nicht.',
  ],
  [
    'only refused files',
    shared([], { skipped: [{ name: 'riesig.pdf', reason: 'too-large' }] }),
    'Zu groß und nicht übernommen: riesig.pdf. Erlaubt sind höchstens 50 MB je Datei.',
  ],
  [
    'only other files',
    shared([
      { key: '/teilen/datei/0', file: new File(['Hallo'], 'notiz.txt') },
    ]),
    'PostFuchs nimmt nur PDFs und Fotos an. Andere Dateien lädt PostFuchs nicht hoch.',
  ],
])('lets the user discard %s', async (_case, waiting, message) => {
  const user = userEvent.setup()
  store.readSharedFiles.mockResolvedValue(waiting)
  renderPage()
  expect(await screen.findByText(message)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Verwerfen' }))
  expect(
    await screen.findByText('Die geteilten Dateien wurden verworfen.'),
  ).toBeVisible()
  expect(store.clearSharedFiles).toHaveBeenCalledWith('teilen-1')
  expect(screen.queryByText(message)).toBeNull()
})
