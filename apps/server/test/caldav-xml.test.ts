import { SaxesParser } from 'saxes'
import { expect, it, vi } from 'vitest'
import { parseMultistatus, parseXml } from '../src/caldav/xml.js'

it.each([
  {
    label: 'a DOCTYPE declaration',
    xml: '<!DOCTYPE d:multistatus><d:multistatus xmlns:d="DAV:"/>',
  },
  { label: '33 nested elements', xml: '<x>'.repeat(33) + '</x>'.repeat(33) },
  {
    label: '50,001 elements',
    xml: '<root>' + '<x/>'.repeat(50_000) + '</root>',
  },
])('stops parsing at $label and reports bad-response', ({ xml }) => {
  const close = vi.spyOn(SaxesParser.prototype, 'close')
  try {
    expect(() => parseXml(xml)).toThrow(
      expect.objectContaining({ code: 'bad-response' }),
    )
    // The rest of this otherwise well-formed input must not be parsed first.
    expect(close).not.toHaveBeenCalled()
  } finally {
    close.mockRestore()
  }
})

it('accepts a nesting depth of 32 and a total of 50,000 elements', () => {
  const root = parseXml(
    '<root>' +
      '<x/>'.repeat(49_968) +
      '<x>'.repeat(31) +
      '</x>'.repeat(31) +
      '</root>',
  )
  expect(root.name).toBe('root')
  expect(root.children).toHaveLength(49_969)
})

it('reads a WebDAV href from CDATA', () => {
  expect(
    parseMultistatus(
      '<d:multistatus xmlns:d="DAV:"><d:response><d:href><![CDATA[/dav/x/]]></d:href></d:response></d:multistatus>',
    ),
  ).toEqual([{ href: '/dav/x/', props: [] }])
})
