import '@testing-library/jest-dom/vitest'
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
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { photoBundle } from '@/lib/photos'
import { PhotoUploadDialog } from './photo-upload'

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
})

function renderUploadWithPhoto() {
  function Upload() {
    const [open, setOpen] = useState(true)
    return open ? (
      <PhotoUploadDialog
        onClose={() => setOpen(false)}
        initial={{
          pages: [
            {
              id: '1',
              file: new File([pngHead], 'erfunden.png'),
              format: 'png',
              rotation: 0,
              url: 'blob:erfunden',
            },
          ],
          problems: [],
        }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    ) : null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Upload />
    </QueryClientProvider>,
  )
}

it('keeps the private photo destination while the upload waits', async () => {
  const user = userEvent.setup()
  const reply = Promise.withResolvers<Response>()
  const fetchMock = vi.fn<typeof fetch>(() => reply.promise)
  vi.stubGlobal('fetch', fetchMock)
  renderUploadWithPhoto()
  await user.click(screen.getByRole('radio', { name: /^Privat/u }))
  act(() => onlineManager.setOnline(false))
  await user.click(
    screen.getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' }),
  )
  const waiting = screen.getByRole('button', {
    name: 'Wartet auf Verbindung …',
  })
  expect(waiting).toBeDisabled()
  expect(waiting).toHaveAttribute('aria-busy', 'true')
  // The destination cannot change while the letter waits to go out.
  expect(screen.getByRole('radio', { name: /^Normal/u })).toBeDisabled()
  expect(screen.getByRole('radio', { name: /^Privat/u })).toBeChecked()
  expect(fetchMock).not.toHaveBeenCalled()
  act(() => onlineManager.setOnline(true))

  const sending = await screen.findByRole('button', {
    name: 'Wird hochgeladen …',
  })
  const close = screen.getByRole('button', { name: 'Schließen' })
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  expect(sending).toHaveAttribute('aria-busy', 'true')
  expect(close).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('dialog')).toBeVisible()
  reply.resolve(
    Response.json({ message: 'Erfundener Upload-Fehler.' }, { status: 409 }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Erfundener Upload-Fehler.',
  )
  expect(fetchMock.mock.calls.map(([input]) => input)).toEqual([
    '/api/uploads/fotos?privat=1',
  ])
  expect(close).toBeEnabled()
  const upload = screen.getByRole('button', {
    name: 'Als Brief mit 1 Seite hochladen',
  })
  expect(upload).toBeEnabled()
  expect(upload).not.toHaveAttribute('aria-busy')
})

it('can close and cancel a photo upload while it waits offline', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  renderUploadWithPhoto()
  act(() => onlineManager.setOnline(false))
  await user.click(
    screen.getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' }),
  )

  expect(
    await screen.findByText(
      'Keine Verbindung. Schließe den Dialog, um das Hochladen abzubrechen.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Wartet auf Verbindung …' }),
  ).toHaveAttribute('aria-busy', 'true')
  expect(fetchMock).not.toHaveBeenCalled()
  const close = screen.getByRole('button', { name: 'Schließen' })
  expect(close).toBeEnabled()
  await user.click(close)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await act(async () => onlineManager.setOnline(true))
  expect(fetchMock).not.toHaveBeenCalled()
})

it('sends nothing after reconnecting when the dialog was closed while waiting', async () => {
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json({ message: 'Erfundener Upload-Fehler.' }, { status: 409 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const onClose = vi.fn()
  const onUploaded = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={onClose}
        initial={{
          pages: [
            {
              id: '1',
              file: new File([pngHead], 'erfunden.png'),
              format: 'png',
              rotation: 0,
              url: 'blob:erfunden',
            },
          ],
          problems: [],
        }}
        intake="scan"
        legacyFolder={false}
        onUploaded={onUploaded}
      />
    </QueryClientProvider>,
  )
  act(() => onlineManager.setOnline(false))
  await user.click(
    screen.getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' }),
  )
  expect(
    screen.getByText(
      'Keine Verbindung. Schließe den Dialog, um das Hochladen abzubrechen.',
    ),
  ).toBeVisible()
  await user.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)

  await act(async () => onlineManager.setOnline(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(fetchMock).not.toHaveBeenCalled()
  expect(onUploaded).not.toHaveBeenCalled()
})

// The start of a PNG with an IHDR of 1240 × 1754 pixels.
const pngHead = (() => {
  const head = new Uint8Array(33)
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  head.set([0x49, 0x48, 0x44, 0x52], 12)
  new DataView(head.buffer).setUint32(16, 1240)
  new DataView(head.buffer).setUint32(20, 1754)
  return head
})()

/** A photo whose reading takes `delay` milliseconds (e.g. from the cloud). */
function slowPhoto(name: string, delay: number) {
  const file = new File([pngHead], name)
  const slice = file.slice.bind(file)
  return Object.assign(file, {
    slice: (start?: number, end?: number) => {
      const part = slice(start, end)
      return {
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) =>
            setTimeout(() => void part.arrayBuffer().then(resolve), delay),
          ),
      }
    },
  }) as File
}

it('keeps pages in the order they were chosen, even if the first choice takes longer to read', async () => {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (file: File) => `blob:${file.name}`,
    revokeObjectURL: () => undefined,
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={() => undefined}
        initial={{ pages: [], problems: [] }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    </QueryClientProvider>,
  )
  const input = screen.getByLabelText('Fotos auswählen')
  fireEvent.change(input, { target: { files: [slowPhoto('erste.png', 0)] } })
  await screen.findByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
  // The second choice takes longer to read than the third.
  fireEvent.change(input, { target: { files: [slowPhoto('zweite.png', 80)] } })
  fireEvent.change(input, { target: { files: [slowPhoto('dritte.png', 0)] } })
  // While a choice is still being checked, the page already there cannot
  // go out alone.
  expect(
    screen.getByRole('button', { name: 'Fotos werden geprüft …' }),
  ).toBeDisabled()

  const button = await screen.findByRole('button', {
    name: 'Als Brief mit 3 Seiten hochladen',
  })
  expect(button).toBeEnabled()
  expect(
    ['Seite 1', 'Seite 2', 'Seite 3'].map((name) =>
      screen.getByRole('img', { name }).getAttribute('src'),
    ),
  ).toEqual(['blob:erste.png', 'blob:zweite.png', 'blob:dritte.png'])
})

it('refuses to bundle a photo that changed since it was chosen', async () => {
  const changed = Object.assign(new File([pngHead], 'foto.png'), {
    // The file now reads shorter than it was when chosen.
    arrayBuffer: async () => new ArrayBuffer(10),
  })
  await expect(
    photoBundle([{ id: '1', file: changed, format: 'png', rotation: 0 }]),
  ).rejects.toThrow(
    'Seite 1 hat sich seit der Auswahl verändert. Bitte wähle das Foto neu.',
  )
})

it('keeps the refusal of an earlier choice when a later choice is fine', async () => {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (file: File) => `blob:${file.name}`,
    revokeObjectURL: () => undefined,
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={() => undefined}
        initial={{ pages: [], problems: [] }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    </QueryClientProvider>,
  )
  const input = screen.getByLabelText('Fotos auswählen')
  const heic = new File(
    [new Uint8Array([0, 0, 0, 24]), 'ftypheic\0\0\0\0mif1heic'],
    'IMG_0001.HEIC',
  )
  fireEvent.change(input, { target: { files: [heic] } })
  fireEvent.change(input, { target: { files: [slowPhoto('gut.png', 0)] } })
  await screen.findByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Nicht übernommen: IMG_0001.HEIC: HEIC-Fotos kann PostFuchs noch nicht lesen.',
  )
})

it('releases the previews when the dialog goes away without being closed', () => {
  vi.useFakeTimers()
  const revoked: string[] = []
  vi.stubGlobal('URL', {
    ...URL,
    revokeObjectURL: (url: string) => revoked.push(url),
  })
  const page = {
    id: '1',
    file: new File([pngHead], 'a.png'),
    format: 'png' as const,
    rotation: 0 as const,
    url: 'blob:vorschau',
  }
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={() => undefined}
        initial={{ pages: [page], problems: [] }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    </QueryClientProvider>,
  )
  unmount()
  vi.runAllTimers()
  vi.useRealTimers()
  expect(revoked).toEqual(['blob:vorschau'])
})

it('benennt die Fotos nach dem Tag in der Zeitzone des Servers, nicht des Geräts (#102)', async () => {
  // 23.11.2026 13:30 UTC is already 24.11.2026 on Kiritimati (UTC+14), but
  // still 23.11.2026 on any device between UTC-10 and UTC+10.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-23T13:30:00Z') })
  const { setServerTimeZone } = await import('@/lib/calendar')
  setServerTimeZone('Pacific/Kiritimati')
  try {
    const user = userEvent.setup()
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        { fileName: 'fotos.tar', source: 'scan', legacy: false },
        { status: 202 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PhotoUploadDialog
          onClose={() => undefined}
          initial={{
            pages: [
              {
                id: '1',
                file: new File([pngHead], 'erfunden.png'),
                format: 'png',
                rotation: 0,
                url: 'blob:erfunden',
              },
            ],
            problems: [],
          }}
          intake="scan"
          legacyFolder={false}
          onUploaded={() => undefined}
        />
      </QueryClientProvider>,
    )
    await user.click(
      screen.getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' }),
    )
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
    expect(decodeURIComponent(headers.get('x-file-name') ?? '')).toBe(
      'Fotos 24.11.2026',
    )
  } finally {
    setServerTimeZone('UTC')
    vi.useRealTimers()
  }
})

it('keeps the date in the photo name free of slashes in an English region', async () => {
  // en-GB shows 24/11/2026; the server keeps only the part after the last
  // slash of a file name, so the letter would be called "2026".
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-24T10:00:00Z') })
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(async () => {
    browserLanguages.mockRestore()
    vi.useRealTimers()
    await setLanguage('de')
    localStorage.clear()
  })
  await setLanguage('en')
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json(
      { fileName: 'fotos.tar', source: 'scan', legacy: false },
      { status: 202 },
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={() => undefined}
        initial={{
          pages: [
            {
              id: '1',
              file: new File([pngHead], 'erfunden.png'),
              format: 'png',
              rotation: 0,
              url: 'blob:erfunden',
            },
          ],
          problems: [],
        }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    </QueryClientProvider>,
  )
  await user.click(
    screen
      .getAllByRole('button')
      .find(
        (button) =>
          /1/.test(button.textContent ?? '') &&
          /upload|hochladen/i.test(button.textContent ?? ''),
      )!,
  )
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
  const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
  const name = decodeURIComponent(headers.get('x-file-name') ?? '')
  expect(name).not.toContain('/')
  expect(name).toMatch(/ 24-11-2026$/)
})

it('names uploaded photos in German whatever the interface language', async () => {
  // en-GB shows 24/11/2026; the server keeps only the part after the last
  // slash of a file name, so the letter would be called "2026".
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-24T10:00:00Z') })
  const browserLanguages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['en-GB'])
  onTestFinished(async () => {
    browserLanguages.mockRestore()
    vi.useRealTimers()
    await setLanguage('de')
    localStorage.clear()
  })
  await setLanguage('en')
  const user = userEvent.setup()
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json(
      { fileName: 'fotos.tar', source: 'scan', legacy: false },
      { status: 202 },
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PhotoUploadDialog
        onClose={() => undefined}
        initial={{
          pages: [
            {
              id: '1',
              file: new File([pngHead], 'erfunden.png'),
              format: 'png',
              rotation: 0,
              url: 'blob:erfunden',
            },
          ],
          problems: [],
        }}
        intake="scan"
        legacyFolder={false}
        onUploaded={() => undefined}
      />
    </QueryClientProvider>,
  )
  await user.click(
    screen
      .getAllByRole('button')
      .find(
        (button) =>
          /1/.test(button.textContent ?? '') &&
          /upload|hochladen/i.test(button.textContent ?? ''),
      )!,
  )
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
  const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers)
  const name = decodeURIComponent(headers.get('x-file-name') ?? '')
  expect(name).toBe('Fotos 24-11-2026')
})
