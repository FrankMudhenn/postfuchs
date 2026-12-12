import { describe, expect, it, vi } from 'vitest'
import {
  addressKind,
  parseCalendarAddress,
  resolveTarget,
  sameService,
} from '../src/caldav/address.js'
import { CalDavError } from '../src/caldav/errors.js'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  networkInterfaces: () => ({
    test0: [
      {
        address: '192.0.2.80',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: '192.0.2.80/24',
      },
    ],
  }),
}))

describe('addressKind', () => {
  it.each([
    ['127.0.0.1', 'never'],
    ['::1', 'never'],
    ['::ffff:7f00:1', 'never'],
    ['::ffff:a9fe:a9fe', 'never'],
    ['::ffff:0:7f00:1', 'never'],
    ['169.254.169.254', 'never'],
    ['fd00:ec2::254', 'never'],
    ['::ffff:127.0.0.1', 'never'],
    ['0.0.0.0', 'never'],
    ['64:ff9b::7f00:1', 'never'],
    ['2002:7f00:1::1', 'never'],
    ['10.1.2.3', 'home'],
    ['192.168.0.9', 'home'],
    ['172.20.0.1', 'home'],
    ['100.64.0.1', 'home'],
    ['fd12:3456::1', 'home'],
    ['192.0.2.10', 'public'],
    ['2001:db8::1', 'public'],
    ['caldav.example', 'never'],
  ])('classifies %s as %s', (address, kind) => {
    expect(addressKind(address)).toBe(kind)
  })
})

describe('parseCalendarAddress', () => {
  it.each([
    'https://anna:geheim@caldav.example/',
    'https://anna@caldav.example/',
    'ftp://caldav.example/',
    'https://caldav.example./',
    'kein link',
  ])('rejects %s as an invalid address', (address) => {
    const parse = () => parseCalendarAddress(address)
    expect(parse).toThrow(CalDavError)
    expect(parse).toThrow(expect.objectContaining({ code: 'address-invalid' }))
  })

  it('drops the fragment from the address', () => {
    expect(parseCalendarAddress('https://caldav.example/dav/#teil').href).toBe(
      'https://caldav.example/dav/',
    )
  })
})

describe('resolveTarget', () => {
  async function expectFailure(result: Promise<unknown>, code: string) {
    await expect(result).rejects.toBeInstanceOf(CalDavError)
    await expect(result).rejects.toMatchObject({ code })
  }

  it('requires HTTPS for a public address', async () => {
    await expectFailure(
      resolveTarget(
        new URL('http://caldav.example/'),
        { allowHomeNetwork: false },
        async () => [{ address: '192.0.2.10', family: 4 }],
      ),
      'address-invalid',
    )
  })

  it('permits HTTP to a home address with explicit permission', async () => {
    await expect(
      resolveTarget(
        new URL('http://caldav.example/'),
        { allowHomeNetwork: true },
        async () => [{ address: '192.168.1.5', family: 4 }],
      ),
    ).resolves.toEqual({ address: '192.168.1.5', family: 4 })
  })

  it('rejects a home address without permission even over HTTPS', async () => {
    await expectFailure(
      resolveTarget(
        new URL('https://caldav.example/'),
        { allowHomeNetwork: false },
        async () => [{ address: '192.168.1.5', family: 4 }],
      ),
      'address-not-allowed',
    )
  })

  it('rejects the entire DNS result when any address is disallowed', async () => {
    await expectFailure(
      resolveTarget(
        new URL('https://caldav.example/'),
        { allowHomeNetwork: false },
        async () => [
          { address: '192.0.2.10', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
      ),
      'address-not-allowed',
    )
  })

  it('rejects an address of the local machine even with home access enabled', async () => {
    await expectFailure(
      resolveTarget(
        new URL('https://caldav.example/'),
        { allowHomeNetwork: true },
        async () => [{ address: '192.0.2.80', family: 4 }],
      ),
      'address-not-allowed',
    )
  })

  it('reports a failed DNS lookup as unreachable', async () => {
    await expectFailure(
      resolveTarget(
        new URL('https://caldav.example/'),
        { allowHomeNetwork: false },
        async () => {
          throw new Error('Synthetic lookup failure')
        },
      ),
      'unreachable',
    )
  })

  it('rejects an IPv6 loopback literal without consulting DNS', async () => {
    const lookup = vi.fn(async () => [{ address: '192.0.2.10', family: 4 }])
    await expectFailure(
      resolveTarget(
        new URL('https://[::1]/'),
        { allowHomeNetwork: true },
        lookup,
      ),
      'address-not-allowed',
    )
    expect(lookup).not.toHaveBeenCalled()
  })
})

describe('sameService', () => {
  it.each([
    ['https://caldav.example.com/', 'https://p12-caldav.example.com/x/', false],
    ['https://caldav.example/', 'https://other.caldav.example/', false],
    ['https://caldav.icloud.com/', 'https://p12-caldav.icloud.com/x/', true],
    ['https://icloud.com.example.org/', 'https://p1.icloud.com/', false],
    ['https://x.myfritz.net/', 'https://y.myfritz.net/', false],
    ['https://caldav.example/', 'https://p1.example/', false],
    ['https://caldav.example.com/', 'http://caldav.example.com/', false],
    ['https://192.0.2.1/', 'https://192.0.2.2/', false],
    ['https://caldav.example.com:8443/', 'https://p1.example.com/', false],
  ])('compares %s and %s as %s', (server, candidate, expected) => {
    expect(sameService(new URL(server), new URL(candidate))).toBe(expected)
  })
})
