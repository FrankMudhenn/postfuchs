import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider, useSaveNotice } from './save-notice'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function NoticeControls() {
  const { notify } = useSaveNotice()
  return (
    <>
      <button onClick={() => notify('ok', 'Gespeichert: Sicherung ist an.')}>
        Erfolg melden
      </button>
      <button onClick={() => notify('ok', 'Gespeichert: Sicherung ist aus.')}>
        Anderen Erfolg melden
      </button>
      <button
        onClick={(event) =>
          notify(
            'error',
            'Nicht gespeichert: Versuch es noch einmal.',
            event.currentTarget,
          )
        }
      >
        Fehler melden
      </button>
    </>
  )
}

function renderControls() {
  render(
    <SaveNoticeProvider>
      <NoticeControls />
    </SaveNoticeProvider>,
  )
}

it('announces success in a persistent status and removes the notice at 3000 ms', () => {
  vi.useFakeTimers()
  renderControls()
  const status = liveRegion()
  expect(status).toHaveAttribute('aria-live', 'polite')
  expect(status).toBeEmptyDOMElement()

  fireEvent.click(screen.getByRole('button', { name: 'Erfolg melden' }))
  expect(status).toHaveTextContent('Gespeichert: Sicherung ist an.')
  act(() => vi.advanceTimersByTime(2999))
  expect(status).toHaveTextContent('Gespeichert: Sicherung ist an.')
  act(() => vi.advanceTimersByTime(1))
  expect(status).toBeInTheDocument()
  expect(status).toBeEmptyDOMElement()
  expect(screen.queryAllByText('Gespeichert: Sicherung ist an.')).toHaveLength(
    0,
  )
})

it('keeps an error alert visible until it is closed', () => {
  vi.useFakeTimers()
  renderControls()

  fireEvent.click(screen.getByRole('button', { name: 'Fehler melden' }))
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Nicht gespeichert: Versuch es noch einmal.',
  )
  act(() => vi.advanceTimersByTime(60000))
  expect(screen.getByRole('alert')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Meldung schließen' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it.each([
  { anchorTop: 700, position: 'top' },
  { anchorTop: 100, position: 'bottom' },
  { anchorTop: 390, position: 'top' },
])(
  'places the stack at $position for an anchor at $anchorTop',
  ({ anchorTop, position }) => {
    vi.stubGlobal('innerHeight', 800)
    renderControls()
    const anchor = screen.getByRole('button', { name: 'Fehler melden' })
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, anchorTop, 100, 30),
    )

    fireEvent.click(anchor)

    expect(
      screen.getByRole('alert').closest('[data-position]'),
    ).toHaveAttribute('data-position', position)
  },
)

it('uses the focused element when no anchor is passed', () => {
  vi.stubGlobal('innerHeight', 800)
  renderControls()
  const anchor = screen.getByRole('button', { name: 'Erfolg melden' })
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 700, 100, 30),
  )
  anchor.focus()

  fireEvent.click(anchor)

  const stack = document.querySelector('[data-position]')
  expect(stack).toHaveAttribute('data-position', 'top')
  expect(stack).toHaveTextContent('Gespeichert: Sicherung ist an.')
})

it('moves a visible error notice away from the newly focused control', () => {
  vi.stubGlobal('innerHeight', 800)
  renderControls()
  const anchor = screen.getByRole('button', { name: 'Fehler melden' })
  const next = screen.getByRole('button', { name: 'Erfolg melden' })
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 100, 100, 30),
  )
  vi.spyOn(next, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 700, 100, 30),
  )

  fireEvent.click(anchor)
  const stack = screen.getByRole('alert').closest('[data-position]')
  expect(stack).toHaveAttribute('data-position', 'bottom')
  act(() => next.focus())
  expect(next).toHaveFocus()
  expect(stack).toHaveAttribute('data-position', 'top')
  expect(screen.getByRole('alert')).toBeVisible()
})

it('makes room by dropping the oldest success and queues additional errors', () => {
  renderControls()
  const error = screen.getByRole('button', { name: 'Fehler melden' })
  fireEvent.click(error)
  fireEvent.click(screen.getByRole('button', { name: 'Erfolg melden' }))
  fireEvent.click(screen.getByRole('button', { name: 'Anderen Erfolg melden' }))
  fireEvent.click(error)
  expect(screen.getAllByRole('alert')).toHaveLength(2)
  expect(liveRegion()).toHaveTextContent('Gespeichert: Sicherung ist aus.')
  expect(screen.queryAllByText('Gespeichert: Sicherung ist an.')).toHaveLength(
    0,
  )

  fireEvent.click(error)
  fireEvent.click(error)
  expect(screen.getAllByRole('alert')).toHaveLength(2)
  expect(liveRegion()).toHaveTextContent('Gespeichert: Sicherung ist aus.')
  fireEvent.click(
    screen.getAllByRole('button', { name: 'Meldung schließen' })[0]!,
  )
  expect(screen.getAllByRole('alert')).toHaveLength(2)
})

it('shows a new success above three errors and then brings the third error back', () => {
  vi.useFakeTimers()
  renderControls()
  const error = screen.getByRole('button', { name: 'Fehler melden' })
  for (let count = 0; count < 3; count++) fireEvent.click(error)
  expect(screen.getAllByRole('alert')).toHaveLength(3)

  fireEvent.click(screen.getByRole('button', { name: 'Erfolg melden' }))
  expect(screen.getByText('Gespeichert: Sicherung ist an.')).toBeVisible()
  expect(screen.getAllByRole('alert')).toHaveLength(2)

  act(() => vi.advanceTimersByTime(3000))
  expect(
    screen.queryByText('Gespeichert: Sicherung ist an.'),
  ).not.toBeInTheDocument()
  expect(screen.getAllByRole('alert')).toHaveLength(3)
})

/** The one polite live region of the rendered tree (no status role, so it never collides with page messages). */
function liveRegion() {
  const regions = document.querySelectorAll<HTMLElement>('[aria-live="polite"]')
  expect(regions).toHaveLength(1)
  return regions[0]!
}

it('stays in place when its own close button gets the focus', () => {
  vi.stubGlobal('innerHeight', 800)
  renderControls()
  const anchor = screen.getByRole('button', { name: 'Fehler melden' })
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 100, 100, 30),
  )
  fireEvent.click(anchor)
  const stack = screen.getByRole('alert').closest('[data-position]')
  expect(stack).toHaveAttribute('data-position', 'bottom')

  const close = screen.getByRole('button', { name: 'Meldung schließen' })
  vi.spyOn(close, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 750, 30, 30),
  )
  act(() => close.focus())
  expect(close).toHaveFocus()
  expect(stack).toHaveAttribute('data-position', 'bottom')
})

it('keeps clear of the control focused when a late answer arrives', () => {
  vi.stubGlobal('innerHeight', 800)
  renderControls()
  const anchor = screen.getByRole('button', { name: 'Fehler melden' })
  const now = screen.getByRole('button', { name: 'Erfolg melden' })
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 100, 100, 30),
  )
  vi.spyOn(now, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 700, 100, 30),
  )

  act(() => now.focus())
  fireEvent.click(anchor)
  expect(screen.getByRole('alert').closest('[data-position]')).toHaveAttribute(
    'data-position',
    'top',
  )
})
