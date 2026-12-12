import { SaxesParser } from 'saxes'
import { CalDavError } from './errors.js'

export const DAV = 'DAV:'
export const CALDAV = 'urn:ietf:params:xml:ns:caldav'

export interface XmlElement {
  ns: string
  name: string
  attributes: Record<string, string>
  children: XmlElement[]
  text: string
}

const maxDepth = 32
const maxElements = 50_000

const badResponse = (cause?: unknown) =>
  new CalDavError('bad-response', cause === undefined ? undefined : { cause })

/**
 * Reads an XML answer of a calendar server into a small tree. No document
 * type declarations (and so no entities of their own) are accepted; saxes
 * itself never loads anything from outside.
 */
export function parseXml(
  source: string,
  responseError: (cause?: unknown) => Error = badResponse,
): XmlElement {
  const parser = new SaxesParser({ xmlns: true, position: false })
  const stack: XmlElement[] = []
  let root: XmlElement | undefined
  let count = 0
  let failed = false
  // Thrown inside the handlers, so parsing stops at once.
  parser.on('doctype', () => {
    failed = true
    throw responseError()
  })
  parser.on('opentag', (tag) => {
    count++
    if (stack.length >= maxDepth || count > maxElements) {
      failed = true
      throw responseError()
    }
    const attributes: Record<string, string> = {}
    for (const attribute of Object.values(tag.attributes))
      if (typeof attribute === 'object') {
        const { local: localName, value } = attribute
        attributes[localName] = value
      }
    const { uri, local: localName, name } = tag
    const element: XmlElement = {
      ns: uri ?? '',
      name: localName ?? name,
      attributes,
      children: [],
      text: '',
    }
    stack.at(-1)?.children.push(element)
    if (stack.length === 0) root ??= element
    stack.push(element)
  })
  const addText = (text: string) => {
    const current = stack.at(-1)
    if (current) current.text += text
  }
  parser.on('text', addText)
  parser.on('cdata', addText)
  parser.on('closetag', () => {
    stack.pop()
  })
  try {
    parser.write(source).close()
  } catch (error) {
    throw responseError(error)
  }
  if (failed || root === undefined) throw responseError()
  return root
}

export function child(
  element: XmlElement | undefined,
  ns: string,
  name: string,
) {
  return element?.children.find((c) => c.ns === ns && c.name === name)
}

export function children(
  element: XmlElement | undefined,
  ns: string,
  name: string,
) {
  return element?.children.filter((c) => c.ns === ns && c.name === name) ?? []
}

export interface DavResponse {
  href: string
  /** Properties that came with status 200, by namespace and name. */
  props: XmlElement[]
}

/** The responses of a 207 Multi-Status with their found properties. */
export function parseMultistatus(
  source: string,
  {
    responseError = badResponse,
    requireHref = false,
  }: { responseError?: (cause?: unknown) => Error; requireHref?: boolean } = {},
): DavResponse[] {
  const root = parseXml(source, responseError)
  if (root.ns !== DAV || root.name !== 'multistatus') throw responseError()
  return children(root, DAV, 'response').flatMap((response) => {
    const href = child(response, DAV, 'href')?.text.trim()
    if (!href) {
      if (requireHref) throw responseError()
      return []
    }
    const props = children(response, DAV, 'propstat')
      .filter((propstat) =>
        /^HTTP\/\d(?:\.\d)? 2\d\d\b/u.test(
          child(propstat, DAV, 'status')?.text.trim() ?? '',
        ),
      )
      .flatMap((propstat) => child(propstat, DAV, 'prop')?.children ?? [])
    return [{ href, props }]
  })
}

export function prop(response: DavResponse, ns: string, name: string) {
  return response.props.find((p) => p.ns === ns && p.name === name)
}

/** Escapes text for use inside an XML element. */
export function escapeXml(value: string) {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
}
