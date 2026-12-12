import { expect, it } from 'vitest'
import { sanitizeTestEnvironment } from './test-environment.mjs'

it('runs the scripts project without inherited provider keys', () => {
  const names = ['OPENAI_ADMIN_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']
  expect(names.filter((name) => Object.hasOwn(process.env, name))).toEqual([])
})

it('drops inherited variables with secret names and provider headers, and keeps test settings', () => {
  const environment = Object.freeze({
    OPENAI_ADMIN_KEY: 'test',
    OPENAI_API_KEY: 'test',
    ANTHROPIC_API_KEY: 'test',
    OPENAI_CUSTOM_HEADERS: 'X-Test-Header: fictional-openai-value',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Test-Header: fictional-anthropic-value',
    GITHUB_TOKEN: 'test',
    test_Secret_suffix: 'test',
    TEST_PASSWORD: 'test',
    TEST_PASSWD_FILE: 'test',
    TEST_CREDENTIALS: 'test',
    test_auth_setting: 'test',
    PATH: '/usr/bin',
    HOME: '/home/test',
    LANG: 'de_DE.UTF-8',
    POSTFUCHS_REQUIRE_SMB_TESTS: '1',
    POSTFUCHS_E2E_RUN_ID: 'test-run',
  })

  expect(sanitizeTestEnvironment(environment)).toEqual({
    PATH: '/usr/bin',
    HOME: '/home/test',
    LANG: 'de_DE.UTF-8',
    POSTFUCHS_REQUIRE_SMB_TESTS: '1',
    POSTFUCHS_E2E_RUN_ID: 'test-run',
  })
})
