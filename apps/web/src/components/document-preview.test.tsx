import '@testing-library/jest-dom/vitest'
import type { DocumentDetail } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentPreview } from './document-preview'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const letter: DocumentDetail = {
  id: 7,
  analysisRevision: 0,
  letterDate: null,
  letterDateState: 'eingang',
  receivedAt: '2026-11-02 08:00:00',
  docType: 'rechnung',
  sender: { id: 3, name: 'Erfundene Energie AG' },
  summary: 'Erfundener Brief',
  analysisCost: null,
  analysisWaitsUntil: null,
  letterState: null,
  sentToProvider: false,
  crossedHint: null,
  crossedOpened: false,
  folders: [],
  removedFolders: [],
  originalFileName: 'erfundener-brief.pdf',
  source: 'scan',
  legacy: false,
  status: 'fertig',
  ocrStatus: 'complete',
  analysisStatus: 'complete',
  processingError: null,
  processingErrorCode: null,
  qualityWarning: null,
  analysisError: null,
  analysisErrorDetails: null,
  canRetry: false,
  canFileWithoutAnalysis: false,
  filedWithoutAnalysis: false,
  hasPdf: true,
  pageCount: 2,
  heldPageCount: null,
  userFields: [],
  paymentDismissed: false,
  tags: [],
  case: null,
  contracts: [],
  onBehalf: null,
  payments: [],
  tasks: [],
}

function renderPreview({
  wide = false,
  status = letter.status,
  pageCount = letter.pageCount,
  ocrStatus = letter.ocrStatus,
  load = () => Response.json({ pages: ['Erfundener Brief', '<b>x</b>'] }),
}: {
  wide?: boolean
  status?: DocumentDetail['status']
  pageCount?: DocumentDetail['pageCount']
  ocrStatus?: DocumentDetail['ocrStatus']
  load?: () => Response | Promise<Response>
} = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (path) =>
    path === '/api/documents/7/text'
      ? load()
      : new Response(null, { status: 404 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  function preview(ocrStatus: DocumentDetail['ocrStatus']) {
    return (
      <QueryClientProvider client={client}>
        <DocumentPreview
          letter={{ ...letter, pageCount, ocrStatus, status }}
          wide={wide}
        />
      </QueryClientProvider>
    )
  }
  const { container, rerender } = render(preview(ocrStatus))
  return {
    user: userEvent.setup(),
    fetchMock,
    container,
    updateOcrStatus: (status: DocumentDetail['ocrStatus']) =>
      rerender(preview(status)),
  }
}

const button = (name: string) => screen.getByRole('button', { name })
const zoomControls = (name = 'Zoom') =>
  within(screen.getByRole('group', { name }))
const image = (page: number) =>
  screen.getByRole('img', { name: `Seite ${page}` })
function largeRequest(container: HTMLElement) {
  return container.querySelector('img[src^="/api/documents/7/pages/1/large"]')
}

function loadImage(element: Element, width: number, height: number) {
  Object.defineProperties(element, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  })
  fireEvent.load(element)
}

it('applies the same zoom to all images and disables controls at the bounds', async () => {
  const { user } = renderPreview()
  expect(screen.getByRole('list', { name: 'Seiten' })).toBeVisible()
  const zoom = zoomControls()
  expect(screen.queryByRole('group', { name: 'Zoom unten' })).toBeNull()
  expect(zoom.getByText('100 %')).toHaveAttribute('aria-live', 'polite')
  expect(zoom.getByRole('button', { name: 'Verkleinern' })).toBeDisabled()
  expect(zoom.getByRole('button', { name: 'Originalgröße' })).toBeDisabled()
  for (const level of ['150 %', '200 %', '250 %', '300 %']) {
    await user.click(zoom.getByRole('button', { name: 'Vergrößern' }))
    expect(zoom.getByText(level)).toBeVisible()
    expect(
      screen.getByRole('group', { name: `Zoom Seite 2, ${level}` }),
    ).toBeVisible()
  }
  expect(image(1)).toHaveStyle({
    transform: 'translate(-100%, -100%) scale(3)',
  })
  expect(image(2)).toHaveStyle({
    transform: 'translate(-100%, -100%) scale(3)',
  })
  expect(zoom.getByRole('button', { name: 'Vergrößern' })).toBeDisabled()
  await user.click(zoom.getByRole('button', { name: 'Verkleinern' }))
  expect(zoom.getByText('250 %')).toBeVisible()
  const bottom = zoomControls('Zoom unten')
  expect(bottom.getByText('250 %')).toBeVisible()
  const pages = screen.getByRole('list', { name: 'Seiten' })
  expect(
    pages.compareDocumentPosition(bottom.getByText('250 %')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  await user.click(bottom.getByRole('button', { name: 'Originalgröße' }))
  expect(screen.queryByRole('group', { name: 'Zoom unten' })).toBeNull()
  expect(screen.getByText('100 %')).toBeVisible()
  expect(image(1)).toHaveStyle({ transform: 'translate(0%, 0%) scale(1)' })
})

it('describes keyboard controls once for all page frames', () => {
  renderPreview()
  const instructions =
    'Mit Plus und Minus vergrößern und verkleinern, mit 0 zurück, mit den Pfeiltasten verschieben.'
  const description = screen.getByText(instructions)
  expect(description).toHaveClass('sr-only')
  for (const name of ['Zoom Seite 1, 100 %', 'Zoom Seite 2, 100 %']) {
    const frame = screen.getByRole('group', { name })
    expect(frame).toHaveAttribute('aria-describedby', description.id)
    expect(frame).toHaveAccessibleDescription(instructions)
  }
})

it('handles only keys that change the zoom or the offset and lets Escape through', () => {
  renderPreview()
  const frame = screen.getByRole('group', { name: 'Zoom Seite 1, 100 %' })
  frame.focus()
  expect(frame).toHaveFocus()
  function keypress(key: string) {
    const event = createEvent.keyDown(frame, { key })
    fireEvent(frame, event)
    return event.defaultPrevented
  }
  expect(keypress('ArrowRight')).toBe(false)
  expect(keypress('-')).toBe(false)
  expect(keypress('+')).toBe(true)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 150 %')
  expect(keypress('=')).toBe(true)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 200 %')
  expect(keypress('Escape')).toBe(false)
  expect(keypress('-')).toBe(true)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 150 %')
  expect(keypress('0')).toBe(true)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 100 %')
  expect(keypress('0')).toBe(false)
})

it('lets ordinary wheel movements scroll and zooms around the pointer with Control', () => {
  renderPreview()
  const frame = screen.getByRole('group', { name: 'Zoom Seite 1, 100 %' })
  const scroll = createEvent.wheel(frame, {
    deltaY: -80,
    clientX: 0,
    clientY: 0,
  })
  fireEvent(frame, scroll)
  expect(scroll.defaultPrevented).toBe(false)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 100 %')
  function controlWheel(deltaY: number, deltaMode = 0) {
    const event = createEvent.wheel(frame, {
      deltaY,
      deltaMode,
      ctrlKey: true,
      clientX: 0,
      clientY: 0,
    })
    fireEvent(frame, event)
    expect(event.defaultPrevented).toBe(true)
  }
  for (const delta of [-40, -40, 1, -20]) {
    controlWheel(delta)
    expect(frame).toHaveAccessibleName('Zoom Seite 1, 100 %')
  }
  controlWheel(-1)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 150 %')
  expect(image(1)).toHaveStyle({ transform: 'translate(0%, 0%) scale(1.5)' })
  expect(image(2)).toHaveStyle({
    transform: 'translate(-25%, -25%) scale(1.5)',
  })
  controlWheel(-99)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 150 %')
  controlWheel(-1, 1)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 200 %')
  controlWheel(1, 2)
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 150 %')
})

it('leaves the small image as the named image until the lazy large image loads', async () => {
  const { user, container } = renderPreview()
  expect(
    container.querySelector('img[src="/api/documents/7/pages/1/large"]'),
  ).toBeNull()
  await user.click(button('Vergrößern'))
  const pending = container.querySelector(
    'img[src="/api/documents/7/pages/1/large"]',
  )!
  expect(pending).toHaveAttribute('loading', 'lazy')
  expect(image(1)).toHaveAttribute('src', '/api/documents/7/pages/1')
  expect(screen.getAllByRole('img', { name: 'Seite 1' })).toHaveLength(1)
  fireEvent.error(pending)
  expect(image(1)).toHaveAttribute('src', '/api/documents/7/pages/1')
  loadImage(pending, 1700, 2200)
  expect(image(1)).toHaveAttribute('src', '/api/documents/7/pages/1/large')
  expect(screen.getAllByRole('img', { name: 'Seite 1' })).toHaveLength(1)
  expect(image(2)).toHaveAttribute('src', '/api/documents/7/pages/2')
})

it('retries a failed large image at most twice after two and five seconds', () => {
  vi.useFakeTimers()
  const { container } = renderPreview()
  fireEvent.click(button('Vergrößern'))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large',
  )
  fireEvent.error(largeRequest(container)!)
  act(() => vi.advanceTimersByTime(1999))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large',
  )
  act(() => vi.advanceTimersByTime(1))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large?versuch=1',
  )
  fireEvent.error(largeRequest(container)!)
  act(() => vi.advanceTimersByTime(4999))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large?versuch=1',
  )
  act(() => vi.advanceTimersByTime(1))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large?versuch=2',
  )
  fireEvent.error(largeRequest(container)!)
  act(() => vi.advanceTimersByTime(60_000))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large?versuch=2',
  )
  expect(image(1)).toHaveAttribute('src', '/api/documents/7/pages/1')
})

it('cancels a scheduled retry when returning to the original zoom', () => {
  vi.useFakeTimers()
  const { container } = renderPreview()
  fireEvent.click(button('Vergrößern'))
  fireEvent.error(largeRequest(container)!)
  fireEvent.click(zoomControls().getByRole('button', { name: 'Originalgröße' }))
  act(() => vi.advanceTimersByTime(60_000))
  expect(largeRequest(container)).toBeNull()
  fireEvent.click(button('Vergrößern'))
  expect(largeRequest(container)).toHaveAttribute(
    'src',
    '/api/documents/7/pages/1/large',
  )
})

it('keeps the small image named when the large route returns a fallback', () => {
  vi.useFakeTimers()
  const { container } = renderPreview()
  fireEvent.click(button('Vergrößern'))
  loadImage(largeRequest(container)!, 465, 600)
  act(() => vi.advanceTimersByTime(60_000))
  expect(image(1)).toHaveAttribute('src', '/api/documents/7/pages/1')
  fireEvent.click(zoomControls().getByRole('button', { name: 'Originalgröße' }))
  fireEvent.click(button('Vergrößern'))
  expect(largeRequest(container)).toBeNull()
})

it('loads separate plain-text pages only after switching to Text and preserves focus', async () => {
  const { user, fetchMock, container } = renderPreview()
  const view = within(screen.getByRole('group', { name: 'Ansicht' }))
  expect(view.getByRole('button', { name: 'Bild' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(fetchMock).not.toHaveBeenCalled()
  await user.click(view.getByRole('button', { name: 'Text' }))
  expect(button('Text')).toHaveFocus()
  expect(button('Text')).toHaveAttribute('aria-pressed', 'true')
  expect(button('Bild')).toHaveAttribute('aria-pressed', 'false')
  expect(await screen.findByRole('heading', { name: 'Seite 1' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Seite 2' })).toBeVisible()
  expect(screen.getByText('Erfundener Brief')).toHaveClass(
    'whitespace-pre-wrap',
    'select-text',
  )
  expect(screen.getByText('<b>x</b>', { exact: true })).toBeVisible()
  expect(container.querySelector('b')).toBeNull()
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/documents/7/text',
    expect.any(Object),
  )
  expect(screen.queryByRole('img', { name: 'Seite 1' })).toBeNull()
  await user.click(button('Bild'))
  expect(button('Bild')).toHaveFocus()
  expect(image(1)).toBeVisible()
})

it('shows the empty text message even when there are no page images', async () => {
  const { user } = renderPreview({
    pageCount: null,
    load: () => Response.json({ pages: [] }),
  })
  expect(
    screen.getByText('Die Seitenvorschau ist noch nicht fertig.'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Vergrößern' })).toBeNull()
  await user.click(button('Text'))
  expect(
    await screen.findByText('Zu diesem Brief gibt es keinen erkannten Text.'),
  ).toBeVisible()
})

it('explains the missing page preview after an OCR error', () => {
  const { container } = renderPreview({
    status: 'fehler',
    ocrStatus: 'error',
    pageCount: null,
    wide: false,
  })
  expect(
    screen.getByText(
      'Für diesen Brief gibt es keine Seitenvorschau. Mit „PDF öffnen“ siehst du die Datei, wie sie angekommen ist.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('link', { name: 'PDF öffnen' })).toHaveAttribute(
    'href',
    '/api/documents/7/pdf',
  )
  expect(container.querySelector('iframe')).toBeNull()
})

it('shows the original in the wide view after an OCR error, as before', () => {
  const { container } = renderPreview({
    status: 'fehler',
    ocrStatus: 'error',
    pageCount: null,
    wide: true,
  })
  expect(container.querySelector('iframe')).toHaveAttribute(
    'src',
    '/api/documents/7/pdf',
  )
  expect(
    screen.queryByText(
      'Für diesen Brief gibt es keine Seitenvorschau. Mit „PDF öffnen“ siehst du die Datei, wie sie angekommen ist.',
    ),
  ).not.toBeInTheDocument()
})

it.each([
  { mode: 'Bild', wide: false },
  { mode: 'Text', wide: true },
])('explains the page limit in the $mode preview', async ({ mode, wide }) => {
  const { user, fetchMock } = renderPreview({
    status: 'zu-viele-seiten',
    ocrStatus: 'pending',
    pageCount: null,
    wide,
  })
  await user.click(button(mode))
  expect(
    screen.getByText(
      'Dieser Brief ist wegen seiner vielen Seiten angehalten. Text und Seitenbilder gibt es erst nach „Trotzdem verarbeiten“.',
    ),
  ).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalled()
})

it.each(['pending', 'running'] as const)(
  'shows that text recognition is still in progress when OCR is %s',
  async (ocrStatus) => {
    const { user } = renderPreview({
      ocrStatus,
      load: () => Response.json({ pages: [] }),
    })
    await user.click(button('Text'))
    expect(await screen.findByText('Der Text wird noch erkannt.')).toBeVisible()
  },
)

it('reloads the text when recognition finishes while the text view is open', async () => {
  const load = vi
    .fn<() => Response>()
    .mockReturnValueOnce(Response.json({ pages: [] }))
    .mockReturnValueOnce(
      Response.json({ pages: ['Erfundener Text nach der Erkennung'] }),
    )
  const { user, updateOcrStatus, fetchMock } = renderPreview({
    ocrStatus: 'running',
    load,
  })
  await user.click(button('Text'))
  expect(await screen.findByText('Der Text wird noch erkannt.')).toBeVisible()
  updateOcrStatus('complete')
  expect(
    await screen.findByText('Erfundener Text nach der Erkennung'),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('shows a readable error when loading text fails', async () => {
  const { user } = renderPreview({
    load: () => new Response(null, { status: 503 }),
  })
  await user.click(button('Text'))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Der Text lässt sich gerade nicht laden.',
  )
})

it('copies only the clicked page and offers manual copying if access is denied', async () => {
  const { user } = renderPreview()
  const writeText = vi.spyOn(navigator.clipboard, 'writeText')
  await user.click(button('Text'))
  await user.click(
    await screen.findByRole('button', { name: 'Text von Seite 2 kopieren' }),
  )
  expect(writeText).toHaveBeenCalledExactlyOnceWith('<b>x</b>')
  expect(button('Kopiert')).toBeVisible()
  writeText.mockRejectedValueOnce(new Error('Not allowed'))
  await user.click(button('Text von Seite 1 kopieren'))
  expect(screen.getByRole('status')).toHaveTextContent(
    'Kopieren geht hier nicht. Du kannst den Text markieren und von Hand kopieren.',
  )
})

it('keeps the most visible page when switching views, even while text is loading', async () => {
  let resolve!: (response: Response) => void
  const answer = new Promise<Response>((done) => {
    resolve = done
  })
  const { user } = renderPreview({ load: () => answer })
  const [first, second] = within(
    screen.getByRole('list', { name: 'Seiten' }),
  ).getAllByRole('listitem')
  vi.spyOn(first!, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, -300, 400, 350),
  )
  vi.spyOn(second!, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 56, 400, 400),
  )
  const scroll = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    value: scroll,
    configurable: true,
  })
  try {
    await user.click(button('Text'))
    expect(screen.getByRole('status')).toHaveTextContent('Text wird geladen …')
    expect(scroll).not.toHaveBeenCalled()
    await act(async () => {
      resolve(Response.json({ pages: ['Erfundener Brief', 'Zweite Seite'] }))
    })
    const section1 = (await screen.findByRole('heading', { name: 'Seite 1' }))
      .parentElement!
    const section2 = screen.getByRole('heading', {
      name: 'Seite 2',
    }).parentElement!
    expect(scroll.mock.contexts).toEqual([section2])
    vi.spyOn(section1, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 56, 400, 400),
    )
    vi.spyOn(section2, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 462, 400, 50),
    )
    await user.click(button('Bild'))
    expect(scroll.mock.contexts).toEqual([section2, first])
    expect(button('Bild')).toHaveFocus()
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})

it('keeps the PDF in wide view and offers the text switch without zoom buttons', async () => {
  const { user } = renderPreview({ wide: true })
  const pdf = screen.getByTitle('PDF: Rechnung von Erfundene Energie AG')
  expect(pdf).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Vergrößern' })).toBeNull()
  await user.click(button('Text'))
  expect(await screen.findByRole('heading', { name: 'Seite 2' })).toBeVisible()
  expect(pdf).not.toBeVisible()
  await user.click(button('Bild'))
  expect(pdf).toBeVisible()
  expect(pdf).toHaveAttribute('src', '/api/documents/7/pdf')
})

function touchFrame() {
  const frame = screen.getByRole('group', { name: 'Zoom Seite 1, 100 %' })
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 400, 600),
  )
  const capture = vi.fn()
  Object.defineProperties(frame, {
    clientWidth: { value: 400 },
    clientHeight: { value: 600 },
    setPointerCapture: { value: capture },
  })
  function point(pointerId: number, clientX: number, clientY: number) {
    return { pointerId, pointerType: 'touch', clientX, clientY, button: 0 }
  }
  return { frame, capture, point }
}

it('zooms around the pinch center and lets the remaining finger pan only that page', () => {
  renderPreview()
  const { frame, capture, point } = touchFrame()
  fireEvent.pointerDown(frame, point(1, 100, 300))
  fireEvent.pointerDown(frame, point(2, 200, 300))
  fireEvent.pointerMove(frame, point(2, 300, 300))
  expect(capture.mock.calls).toEqual([[1], [2]])
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 200 %')
  expect(image(1)).toHaveStyle({ transform: 'translate(-25%, -50%) scale(2)' })
  fireEvent.pointerUp(frame, point(2, 300, 300))
  fireEvent.pointerMove(frame, point(1, 150, 360))
  fireEvent.pointerUp(frame, point(1, 150, 360))
  expect(image(1)).toHaveStyle({
    transform: 'translate(-12.5%, -40%) scale(2)',
  })
  expect(image(2)).toHaveStyle({ transform: 'translate(-50%, -50%) scale(2)' })
})

it('toggles between original size and 200 percent at the point of a double tap', () => {
  renderPreview()
  const { frame, point } = touchFrame()
  function doubleTap() {
    for (const pointerId of [1, 2]) {
      fireEvent.pointerDown(frame, point(pointerId, 100, 150))
      fireEvent.pointerUp(frame, point(pointerId, 100, 150))
    }
  }
  doubleTap()
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 200 %')
  expect(image(1)).toHaveStyle({ transform: 'translate(-25%, -25%) scale(2)' })
  doubleTap()
  expect(frame).toHaveAccessibleName('Zoom Seite 1, 100 %')
  expect(image(1)).toHaveStyle({ transform: 'translate(0%, 0%) scale(1)' })
})
