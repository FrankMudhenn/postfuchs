import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ExternalLink } from './external-link'

afterEach(cleanup)

it('keeps the comma immediately after the visible link text', () => {
  render(
    <p>
      von <ExternalLink href="https://example.com">Anthropic</ExternalLink>, die
    </p>,
  )

  const link = screen.getByRole('link')
  const directText = Array.from(link.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
  expect(directText).toEqual(['Anthropic'])
})
