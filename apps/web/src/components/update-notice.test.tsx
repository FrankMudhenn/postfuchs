import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import * as appUpdate from '@/lib/app-update'
import { UpdateNotice } from './update-notice'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows a reload in progress and allows another attempt when the page stays open', async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  vi.spyOn(appUpdate, 'useUpdateNotice').mockReturnValue('available')
  const reload = vi
    .spyOn(appUpdate.updateWatch, 'reloadNow')
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const user = userEvent.setup()
  render(<UpdateNotice />)
  const button = screen.getByRole('button', { name: 'Neu laden' })

  await user.click(button)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByText('Seite wird neu geladen …')).toBeInTheDocument()
  await user.click(button)
  expect(reload).toHaveBeenCalledTimes(1)

  await act(() => first.resolve())
  expect(button).toBeEnabled()
  expect(button).not.toHaveAttribute('aria-busy')
  await user.click(button)
  expect(reload).toHaveBeenCalledTimes(2)
  expect(button).toBeDisabled()
  await act(() => second.resolve())
  expect(button).toBeEnabled()
})
