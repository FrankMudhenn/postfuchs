import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { CalDavError } from './errors.js'

/**
 * Where PostFuchs may send the calendar password and the task entries
 * (#127). Only https, and only to addresses on the internet; addresses of
 * the home network only when the household allowed them (then plain http
 * too, since home servers often have no certificate). Never this machine,
 * link-local addresses (cloud metadata services) or other special ranges:
 * a calendar address must not reach services of the server itself.
 */

// This machine, "this network", link-local, multicast, broadcast and other
// ranges no calendar lives in. Always refused.
const never = new BlockList()
never.addSubnet('0.0.0.0', 8, 'ipv4')
never.addSubnet('127.0.0.0', 8, 'ipv4')
never.addSubnet('169.254.0.0', 16, 'ipv4')
never.addSubnet('192.0.0.0', 24, 'ipv4')
never.addSubnet('198.18.0.0', 15, 'ipv4')
never.addSubnet('224.0.0.0', 4, 'ipv4')
never.addSubnet('240.0.0.0', 4, 'ipv4')
never.addAddress('::', 'ipv6')
never.addAddress('::1', 'ipv6')
never.addSubnet('fe80::', 10, 'ipv6')
never.addSubnet('ff00::', 8, 'ipv6')
// IPv4 embedded in IPv6 (NAT64, 6to4, IPv4-compatible) could hide any of
// the addresses above; no calendar needs them.
never.addSubnet('64:ff9b::', 96, 'ipv6')
never.addSubnet('64:ff9b:1::', 48, 'ipv6')
never.addSubnet('2002::', 16, 'ipv6')
never.addSubnet('::', 96, 'ipv6')
// IPv4-translated addresses (SIIT); the IPv4-mapped ones are checked as IPv4.
never.addSubnet('::ffff:0:0:0', 96, 'ipv6')
// The metadata service of some cloud providers over IPv6.
never.addAddress('fd00:ec2::254', 'ipv6')

// Private networks (RFC 1918), shared address space (RFC 6598, used by
// some VPNs) and unique local IPv6 addresses.
const home = new BlockList()
home.addSubnet('10.0.0.0', 8, 'ipv4')
home.addSubnet('172.16.0.0', 12, 'ipv4')
home.addSubnet('192.168.0.0', 16, 'ipv4')
home.addSubnet('100.64.0.0', 10, 'ipv4')
home.addSubnet('fc00::', 7, 'ipv6')

export type AddressKind = 'public' | 'home' | 'never'

/** What kind of address this is; anything not an IP address is 'never'. */
export function addressKind(address: string): AddressKind {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address)?.[1]
  const plain = mapped ?? address
  const family = isIP(plain)
  if (family === 0) return 'never'
  const type = family === 4 ? 'ipv4' : 'ipv6'
  if (never.check(plain, type)) return 'never'
  if (home.check(plain, type)) return 'home'
  return 'public'
}

/**
 * A calendar address as typed: https (or http), a host, no user name or
 * password in it, no fragment. Throws 'address-invalid' otherwise.
 */
export function parseCalendarAddress(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new CalDavError('address-invalid')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new CalDavError('address-invalid')
  // Sign-in data belongs in the fields for it, never in an address that is
  // shown and stored in plain text.
  if (url.username !== '' || url.password !== '')
    throw new CalDavError('address-invalid')
  // A trailing dot would make "example.com." a parent of every name.
  if (url.hostname === '' || url.hostname.endsWith('.'))
    throw new CalDavError('address-invalid')
  url.hash = ''
  return url
}

export interface ResolvedTarget {
  /** The one address the connection goes to. */
  address: string
  family: 4 | 6
}

export type Lookup = (
  host: string,
) => Promise<{ address: string; family: number }[]>

export const systemLookup: Lookup = (host) =>
  dnsLookup(host, { all: true, verbatim: true })

export interface AddressPolicy {
  allowHomeNetwork: boolean
  /** Only for tests: the kind an address counts as. */
  classify?: (address: string) => AddressKind
}

/** The addresses of this machine's own network interfaces. */
function ownAddresses() {
  // A block list compares addresses, not their spelling (IPv6 forms).
  const own = new BlockList()
  for (const entries of Object.values(networkInterfaces()))
    for (const entry of entries ?? []) {
      const address = entry.address.replace(/%.*$/u, '')
      const family = isIP(address)
      if (family !== 0) own.addAddress(address, family === 4 ? 'ipv4' : 'ipv6')
    }
  return own
}

/** addressKind, and this machine's own addresses count as 'never'. */
function systemKind(address: string): AddressKind {
  const plain =
    /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address)?.[1] ?? address
  const family = isIP(plain)
  if (family === 0) return 'never'
  if (ownAddresses().check(plain, family === 4 ? 'ipv4' : 'ipv6'))
    return 'never'
  return addressKind(address)
}

/**
 * Resolves the host of `url` and checks every address it resolves to. The
 * connection then goes to exactly the checked address, so a second lookup
 * (DNS rebinding) cannot lead elsewhere. Plain http only when every address
 * lies in the home network and the household allowed it.
 */

export async function resolveTarget(
  url: URL,
  policy: AddressPolicy,
  lookup: Lookup = systemLookup,
): Promise<ResolvedTarget> {
  const classify = policy.classify ?? systemKind
  // URL keeps IPv6 literals in brackets.
  const host = url.hostname.replace(/^\[(.*)\]$/u, '$1')
  let addresses: { address: string; family: number }[]
  if (isIP(host) !== 0) {
    addresses = [{ address: host, family: isIP(host) }]
  } else {
    try {
      addresses = await lookup(host)
    } catch (error) {
      throw new CalDavError('unreachable', { cause: error })
    }
  }
  if (addresses.length === 0) throw new CalDavError('unreachable')
  const kinds = addresses.map(({ address }) => classify(address))
  if (kinds.includes('never')) throw new CalDavError('address-not-allowed')
  if (kinds.includes('home') && !policy.allowHomeNetwork)
    throw new CalDavError('address-not-allowed')
  if (url.protocol === 'http:' && !kinds.every((kind) => kind === 'home'))
    throw new CalDavError('address-invalid')
  const first = addresses[0]!
  return { address: first.address, family: first.family === 6 ? 6 : 4 }
}

/**
 * Whether `candidate` may be used with the password given for `server`:
 * the same scheme, host and port, or two hosts of a provider known to
 * hand out the calendars of one account on several of its hosts (iCloud:
 * caldav.icloud.com and p12-caldav.icloud.com).
 */
export function sameService(server: URL, candidate: URL): boolean {
  if (server.protocol !== candidate.protocol) return false
  if (server.host === candidate.host) return true
  if (server.port !== candidate.port) return false
  const a = server.hostname.toLowerCase()
  const b = candidate.hostname.toLowerCase()
  // A shared name ending says nothing about who owns a host (co.uk,
  // dynamic DNS, hosting), so only providers known to spread one account
  // over several hosts count.
  return siblingProviders.some(
    (provider) =>
      (a === provider || a.endsWith(`.${provider}`)) &&
      (b === provider || b.endsWith(`.${provider}`)),
  )
}

/** Providers that hand out calendars on other hosts of their own domain. */
const siblingProviders = ['icloud.com']
