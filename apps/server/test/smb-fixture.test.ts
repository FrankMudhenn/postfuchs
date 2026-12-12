import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { missingSmbTools, smbFixture } from './smb-fixture.js'

// Node scripts need `.cjs`: inside the repository they would count as modules.
async function fakeProgram(name = 'server') {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-smb-program-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const program = join(directory, name)
  const log = join(directory, 'starts')
  return {
    program,
    log,
    write: (script: string) => writeFile(program, script, { mode: 0o700 }),
  }
}

const options = { timeout: 30_000 }

// Where the SMB tests are required, missing tools must fail instead of skip.
const requireTools = process.env.POSTFUCHS_REQUIRE_SMB_TESTS === '1'

describe.skipIf(!requireTools && missingSmbTools.length > 0)(
  'Samba test fixture',
  options,
  () => {
    it('reports an immediate exit after three starts', async () => {
      const fake = await fakeProgram()
      await fake.write(`#!/bin/sh
echo start >> "$(dirname "$0")/starts"
exit 1
`)

      await expect(smbFixture({ program: fake.program })).rejects.toThrow(
        /^Testdienst nicht gestartet \(Versuche: 3\): smbd exited \(code 1\)$/,
      )
      expect(await readFile(fake.log, 'utf8')).toBe('start\nstart\nstart\n')
    })

    it('rejects a service that accepts TCP connections without speaking SMB', async () => {
      const fake = await fakeProgram('server.cjs')
      await fake.write(`#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { join } = require('node:path')
const config = readFileSync(process.argv[process.argv.indexOf('-s') + 1], 'utf8')
const port = Number(config.match(/smb ports = (\\d+)/)[1])
const server = createServer((socket) => socket.on('error', () => {}))
server.listen(port, '127.0.0.1', () => {
  appendFileSync(join(__dirname, 'starts'), 'listening\\n')
})
`)

      // Long enough for the fake to be listening on a busy machine, too.
      await expect(
        smbFixture({ program: fake.program, attemptMs: 3_000 }),
      ).rejects.toThrow(
        /^Testdienst nicht gestartet \(Versuche: 3\): smbd did not answer the SMB probe$/,
      )
      expect(await readFile(fake.log, 'utf8')).toBe(
        'listening\nlistening\nlistening\n',
      )
    })

    it('starts on the second attempt when the first one exits', async () => {
      const fake = await fakeProgram()
      await fake.write(`#!/bin/sh
log="$(dirname "$0")/starts"
if [ ! -f "$log" ]; then
  echo start >> "$log"
  exit 1
fi
echo start >> "$log"
exec smbd "$@"
`)

      await smbFixture({ program: fake.program })
      expect(await readFile(fake.log, 'utf8')).toBe('start\nstart\n')
    })

    it('reports an unexpected exit after removing the fixture directory', async () => {
      const fake = await fakeProgram()
      await fake.write(`#!/bin/sh
echo "$$" > "$(dirname "$0")/starts"
exec smbd "$@"
`)

      let cleanUp!: () => Promise<void>
      const fixture = await smbFixture({ program: fake.program }, (cleanup) => {
        cleanUp = cleanup
        // Safety net if the test fails before it cleans up itself.
        onTestFinished(() => cleanup().catch(() => undefined))
      })
      const pid = Number(await readFile(fake.log, 'utf8'))
      process.kill(pid, 'SIGKILL')
      await expect
        .poll(() => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        })
        .toBe(false)
      await expect(cleanUp()).rejects.toThrow(
        'Testdienst ausgestiegen: smbd exited (SIGKILL)',
      )
      await expect(stat(fixture.directory)).rejects.toMatchObject({
        code: 'ENOENT',
      })
    })
  },
)
