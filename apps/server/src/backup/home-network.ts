import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { BackupError } from './target.js'

/**
 * Addresses of the home network (#69): letters, also those from "privat",
 * may only go to a NAS there. Private ranges (RFC 1918), this machine,
 * link-local, and the IPv6 equivalents (unique local, link-local).
 */
const home = new BlockList()
home.addSubnet('10.0.0.0', 8, 'ipv4')
home.addSubnet('172.16.0.0', 12, 'ipv4')
home.addSubnet('192.168.0.0', 16, 'ipv4')
home.addSubnet('127.0.0.0', 8, 'ipv4')
home.addSubnet('169.254.0.0', 16, 'ipv4')
home.addAddress('::1', 'ipv6')
home.addSubnet('fc00::', 7, 'ipv6')
home.addSubnet('fe80::', 10, 'ipv6')

export function isHomeAddress(address: string) {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address)?.[1]
  if (mapped) return home.check(mapped, 'ipv4')
  const family = isIP(address)
  if (family === 4) return home.check(address, 'ipv4')
  if (family === 6) return home.check(address, 'ipv6')
  return false
}

/**
 * The address to connect to: the host itself if it is an address, else
 * what the name resolves to. Every address it resolves to must lie in the
 * home network; the connection then goes to exactly the checked address, so
 * a second lookup cannot lead elsewhere.
 */
export async function homeAddress(host: string) {
  if (isIP(host) !== 0) {
    if (!isHomeAddress(host)) throw new BackupError('not-home-network')
    return host
  }
  let addresses: { address: string }[]
  try {
    addresses = await lookup(host, { all: true })
  } catch (error) {
    throw new BackupError('unreachable', { cause: error })
  }
  if (
    addresses.length === 0 ||
    !addresses.every(({ address }) => isHomeAddress(address))
  )
    throw new BackupError('not-home-network')
  return addresses[0]!.address
}
