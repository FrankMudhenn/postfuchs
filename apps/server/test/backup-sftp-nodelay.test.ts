import ssh2 from 'ssh2'
import { expect, it, vi } from 'vitest'
import { fetchHostKey, sftpTarget } from '../src/backup/sftp-target.js'
import { Secret } from '../src/config.js'
import { fakeNas } from './nas-fixture.js'

// Nagle's algorithm with delayed acknowledgements cost about 80 ms per SFTP
// request (#190); both connections to the NAS must send right away. ssh2 is
// a dependency, so watching its socket option is fine.
it('sends every packet right away on both connections to the NAS', async () => {
  const nas = await fakeNas()
  const setNoDelay = vi.spyOn(ssh2.Client.prototype, 'setNoDelay')
  try {
    const endpoint = { host: '127.0.0.1', port: nas.port }
    const hostKey = await fetchHostKey(endpoint, 5_000)
    expect(setNoDelay.mock.calls).toEqual([[true]])

    const session = await sftpTarget({
      ...endpoint,
      username: nas.username,
      password: new Secret(nas.password),
      path: '/Sicherung',
      hostKey,
      onHostKeyChanged: () => undefined,
    }).open()
    await session.close()
    expect(setNoDelay.mock.calls).toEqual([[true], [true]])
  } finally {
    setNoDelay.mockRestore()
  }
}, 20_000)
