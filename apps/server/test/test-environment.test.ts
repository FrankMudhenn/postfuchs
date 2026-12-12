import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

it('drops inherited provider keys when Vitest starts from the repository root', async () => {
  const run = promisify(execFile)
  await expect(
    run(
      'npx',
      [
        '--offline',
        '--no',
        'vitest',
        'run',
        '--project',
        'scripts',
        'scripts/test-environment.test.ts',
      ],
      {
        cwd: new URL('../../../', import.meta.url),
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          npm_config_logs_max: '0',
          npm_config_update_notifier: 'false',
          npm_config_userconfig: '/dev/null',
          npm_config_globalconfig: '/dev/postfuchs-test-npmrc',
          OPENAI_ADMIN_KEY: 'synthetic-admin-key',
          OPENAI_API_KEY: 'synthetic-openai-key',
          ANTHROPIC_API_KEY: 'synthetic-anthropic-key',
        },
        timeout: 90_000,
      },
    ),
  ).resolves.toMatchObject({
    stdout: expect.stringContaining('scripts/test-environment.test.ts'),
  })
}, 100_000)
