import type { CalendarChoice } from '@postfuchs/shared'
import { parseCalendarAddress, sameService } from './address.js'
import { CalDavError } from './errors.js'
import type { CalDavAccess, CalDavHttp, CalDavResponse } from './http.js'
import {
  CALDAV,
  child,
  children,
  DAV,
  parseMultistatus,
  parseXml,
  prop,
} from './xml.js'

const discoveryBytes = 2 * 1024 * 1024
/** Listing a big calendar: names and ETags only. */
const listingBytes = 8 * 1024 * 1024
const entryBytes = 256 * 1024
const answerBytes = 64 * 1024
const maxCalendars = 100

const xmlHeaders = { 'content-type': 'application/xml; charset=utf-8' }

const principalQuery = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:current-user-principal/><d:resourcetype/><c:calendar-home-set/></d:prop>
</d:propfind>`

const homeQuery = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-home-set/></d:prop>
</d:propfind>`

const calendarsQuery = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop>
</d:propfind>`

const etagQuery = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>`

function failure(response: CalDavResponse): never {
  if (response.status === 401 || response.status === 403)
    throw new CalDavError('auth-rejected')
  if (response.status >= 300 && response.status < 400)
    throw new CalDavError('bad-response')
  throw new CalDavError('unreachable')
}

/** The name of the calendar folder, readable, without slashes. */
function folderName(url: URL) {
  const segments = url.pathname.split('/').filter(Boolean)
  try {
    return decodeURIComponent(segments.at(-1) ?? url.hostname)
  } catch {
    return segments.at(-1) ?? url.hostname
  }
}

function withSlash(url: URL) {
  const copy = new URL(url)
  if (!copy.pathname.endsWith('/')) copy.pathname += '/'
  return copy
}

/**
 * The UID of the event in a calendar file: of the VEVENT components only
 * (property names in any case), and only when they all name the same one;
 * otherwise undefined, which never counts as PostFuchs's own.
 */
export function eventUid(ics: string) {
  const lines = ics.replace(/\r?\n[ \t]/gu, '').split(/\r?\n/u)
  const uids = new Set<string>()
  // Components open around the current line; a UID counts only directly
  // in a VEVENT (not in a VALARM inside it), and every VEVENT needs one.
  const open: string[] = []
  let events = 0
  let eventsWithUid = 0
  let current: string | undefined
  for (const line of lines) {
    const upper = line.toUpperCase()
    if (upper.startsWith('BEGIN:')) {
      open.push(upper.slice(6))
      if (upper === 'BEGIN:VEVENT') {
        events++
        current = undefined
      }
    } else if (upper.startsWith('END:')) {
      if (open.pop() === 'VEVENT' && current !== undefined) eventsWithUid++
    } else if (open.at(-1) === 'VEVENT' && /^UID(?:;[^:]*)?:/iu.test(line)) {
      current = line.slice(line.indexOf(':') + 1).trim()
      uids.add(current)
    }
  }
  return events > 0 && eventsWithUid === events && uids.size === 1
    ? [...uids][0]
    : undefined
}

/**
 * The calendar server side of the connection (#127): find the calendars of
 * an account, and write, read and remove single entries. Every call goes
 * through `CalDavHttp`, which checks the address of each request.
 */
export function createCalDavClient(network: CalDavHttp) {
  async function propfind(
    url: URL,
    depth: '0' | '1',
    body: string,
    access: CalDavAccess,
    maxBytes = discoveryBytes,
    beforeSend?: () => void,
  ) {
    return network.request(
      {
        method: 'PROPFIND',
        url,
        headers: { ...xmlHeaders, depth },
        body,
        maxBytes,
        beforeSend,
      },
      access,
    )
  }

  /** An href from the answer, absolute, and only on the same service. */
  function resolveHref(server: URL, base: URL, href: string) {
    let url: URL
    try {
      url = new URL(href, base)
    } catch {
      throw new CalDavError('bad-response')
    }
    if (url.username || url.password) throw new CalDavError('bad-response')
    if (!sameService(server, url)) throw new CalDavError('redirect-elsewhere')
    url.hash = ''
    return url
  }

  function calendarsIn(server: URL, response: CalDavResponse) {
    const found: CalendarChoice[] = []
    for (const entry of parseMultistatus(response.body)) {
      const type = prop(entry, DAV, 'resourcetype')
      if (!child(type, CALDAV, 'calendar')) continue
      const components = prop(entry, CALDAV, 'supported-calendar-component-set')
      if (
        components &&
        !children(components, CALDAV, 'comp').some(
          (comp) => comp.attributes.name?.toUpperCase() === 'VEVENT',
        )
      )
        continue
      let url: URL
      try {
        url = withSlash(resolveHref(server, response.url, entry.href))
      } catch {
        // A shared calendar on another machine is left out, not the rest.
        continue
      }
      const name = prop(entry, DAV, 'displayname')?.text.trim()
      found.push({ url: url.href, name: name || folderName(url) })
      if (found.length >= maxCalendars) break
    }
    return found
  }

  return {
    /**
     * The calendars for appointments of this account. `serverUrl` may be
     * the server, the account or a calendar itself.
     */
    async discover(serverUrl: string, access: CalDavAccess) {
      const server = parseCalendarAddress(serverUrl)
      let start = await propfind(server, '0', principalQuery, access)
      if (
        start.status === 404 ||
        start.status === 405 ||
        start.status === 400
      ) {
        start = await propfind(
          new URL('/.well-known/caldav', server),
          '0',
          principalQuery,
          access,
        )
      }
      if (start.status !== 207) failure(start)
      const [self] = parseMultistatus(start.body)
      if (!self) throw new CalDavError('unreachable')
      // The address is a calendar itself.
      if (child(prop(self, DAV, 'resourcetype'), CALDAV, 'calendar')) {
        const one = await propfind(start.url, '0', calendarsQuery, access)
        if (one.status !== 207) failure(one)
        const calendars = calendarsIn(server, one)
        if (calendars.length === 0) throw new CalDavError('no-calendars')
        return calendars
      }
      let homeHref = child(
        prop(self, CALDAV, 'calendar-home-set'),
        DAV,
        'href',
      )?.text.trim()
      if (!homeHref) {
        const principalHref = child(
          prop(self, DAV, 'current-user-principal'),
          DAV,
          'href',
        )?.text.trim()
        if (!principalHref) throw new CalDavError('unreachable')
        const principal = resolveHref(server, start.url, principalHref)
        const answer = await propfind(principal, '0', homeQuery, access)
        if (answer.status !== 207) failure(answer)
        const [entry] = parseMultistatus(answer.body)
        homeHref = entry
          ? child(
              prop(entry, CALDAV, 'calendar-home-set'),
              DAV,
              'href',
            )?.text.trim()
          : undefined
        if (!homeHref) throw new CalDavError('no-calendars')
        start = answer
      }
      const home = resolveHref(server, start.url, homeHref)
      const listing = await propfind(home, '1', calendarsQuery, access)
      if (listing.status !== 207) failure(listing)
      const calendars = calendarsIn(server, listing)
      if (calendars.length === 0) throw new CalDavError('no-calendars')
      return calendars
    },

    /**
     * Writes one entry. `create`: only if nothing is there yet; otherwise
     * only over the version with this ETag. 'taken' means the condition did
     * not hold; the caller then looks at what is there.
     */
    async put(
      href: URL,
      ics: string,
      condition: { create: true } | { etag: string },
      access: CalDavAccess,
      beforeSend?: () => void,
    ): Promise<{ etag: string | null } | 'taken'> {
      const response = await network.request(
        {
          method: 'PUT',
          followRedirects: false,
          beforeSend,
          url: href,
          headers: {
            'content-type': 'text/calendar; charset=utf-8',
            ...('create' in condition
              ? { 'if-none-match': '*' }
              : { 'if-match': condition.etag }),
          },
          body: ics,
          maxBytes: answerBytes,
        },
        access,
      )
      if (response.url.href !== href.href) throw new CalDavError('bad-response')
      if (response.status >= 200 && response.status < 300) {
        const etag = response.headers.etag
        return { etag: typeof etag === 'string' && etag !== '' ? etag : null }
      }
      if (response.status === 412) return 'taken'
      if (response.status === 401) throw new CalDavError('auth-rejected')
      if (response.status >= 300 && response.status < 400)
        throw new CalDavError('bad-response')
      if (response.status === 403) {
        // CalDAV states a refused entry as 403 with a precondition in the
        // body (RFC 4791, e.g. a UID that is already used); a bare 403
        // means the account may not write here.
        if (preconditionOfCalDav(response.body))
          throw new CalDavError('entry-rejected')
        throw new CalDavError('auth-rejected')
      }
      if (response.status === 404 || response.status === 409)
        throw new CalDavError('calendar-missing')
      if ([400, 413, 415, 422, 507].includes(response.status))
        throw new CalDavError('entry-rejected')
      throw new CalDavError('unreachable')
    },

    /** One entry and its ETag, or null if there is none. */
    async get(href: URL, access: CalDavAccess, beforeSend?: () => void) {
      const response = await network.request(
        {
          method: 'GET',
          url: href,
          maxBytes: entryBytes,
          followRedirects: false,
          beforeSend,
        },
        access,
      )
      if (response.url.href !== href.href) throw new CalDavError('bad-response')
      if (response.status === 404 || response.status === 410) return null
      if (response.status !== 200) failure(response)
      const etag = response.headers.etag
      return {
        ics: response.body,
        etag: typeof etag === 'string' && etag !== '' ? etag : null,
      }
    },

    /** Removes one entry; 'gone' also when it was not there. */
    async remove(
      href: URL,
      etag: string | null,
      access: CalDavAccess,
      beforeSend?: () => void,
    ): Promise<'gone' | 'taken'> {
      const response = await network.request(
        {
          method: 'DELETE',
          followRedirects: false,
          beforeSend,
          url: href,
          headers: etag === null ? {} : { 'if-match': etag },
          maxBytes: 0,
        },
        access,
      )
      if (response.url.href !== href.href) throw new CalDavError('bad-response')
      if (
        (response.status >= 200 && response.status < 300) ||
        response.status === 404 ||
        response.status === 410
      )
        return 'gone'
      if (response.status === 412) return 'taken'
      failure(response)
    },

    /** Names and ETags of all entries in a calendar. */
    async list(
      calendarUrl: URL,
      access: CalDavAccess,
      beforeSend?: () => void,
    ) {
      const response = await propfind(
        calendarUrl,
        '1',
        etagQuery,
        access,
        listingBytes,
        beforeSend,
      )
      if (response.status === 404) throw new CalDavError('calendar-missing')
      if (response.status !== 207) failure(response)
      return parseMultistatus(response.body).flatMap((entry) => {
        let href: URL
        try {
          href = new URL(entry.href, response.url)
        } catch {
          // A name PostFuchs cannot read is none of its own.
          return []
        }
        return [
          { href, etag: prop(entry, DAV, 'getetag')?.text.trim() || null },
        ]
      })
    },

    /** Whether the calendar answers at all (before writing entries). */
    async probe(
      calendarUrl: URL,
      access: CalDavAccess,
      beforeSend?: () => void,
    ) {
      const response = await propfind(
        calendarUrl,
        '0',
        etagQuery,
        access,
        answerBytes,
        beforeSend,
      )
      if (response.status === 404) throw new CalDavError('calendar-missing')
      if (response.status !== 207) failure(response)
    },
  }
}

function preconditionOfCalDav(body: string) {
  if (!body.trim()) return false
  try {
    const root = parseXml(body)
    return (
      root.ns === DAV &&
      root.name === 'error' &&
      root.children.some((element) => element.ns === CALDAV)
    )
  } catch {
    return false
  }
}

export type CalDavClient = ReturnType<typeof createCalDavClient>
