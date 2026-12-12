import { expect, it } from 'vitest'
import { checkLockfile } from './check-licenses.mjs'

it.each([
  ['MIT'],
  ['(MIT OR GPL-2.0-only)'],
  ['Apache-2.0 WITH LLVM-exception'],
  ['MIT OR GPL-2.0-only AND SSPL-1.0'],
  ['((MIT OR GPL-2.0-only) AND Apache-2.0)'],
  ['GPL-2.0-or-later'],
  ['GPL-2.0+'],
  ['LGPL-2.1-only'],
])('accepts %s', (license) => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: { 'node_modules/a': { version: '1.0.0', license } },
    }).problems,
  ).toEqual([])
})

it.each([
  ['MIT AND GPL-2.0-only', 'nicht verträglich'],
  ['(MIT OR GPL-2.0-only) AND SSPL-1.0', 'nicht verträglich'],
  ['SSPL-1.0', 'nicht verträglich'],
  ['GPL-2.0', 'nicht verträglich'],
  ['GPL-3.0-only', 'nicht verträglich'],
  ['AGPL-3.0-only', 'nicht verträglich'],
  ['GPL-2.0-only WITH Classpath-exception-2.0', 'nicht verträglich'],
  ['SEE LICENSE IN LICENSE.md', 'unklar'],
  ['MIT OR (Apache-2.0 AND)', 'unklar'],
  ['MIT WITH', 'unklar'],
  ['MIT WITH Unknown-exception', 'unklar'],
])('reports %s as %s', (license, reason) => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: { 'node_modules/a': { version: '1.0.0', license } },
    }).problems,
  ).toEqual([{ name: 'a', version: '1.0.0', license, dev: false, reason }])
})

it('reports a missing license as unclear', () => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: { 'node_modules/a': { version: '1.0.0' } },
    }).problems,
  ).toEqual([
    {
      name: 'a',
      version: '1.0.0',
      license: undefined,
      dev: false,
      reason: 'unklar',
    },
  ])
})

it('includes nested and scoped packages and skips workspace links', () => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: {
        '': { version: '0.1.0', workspaces: ['packages/y'] },
        'packages/y': { version: '0.1.0' },
        'node_modules/y': { resolved: 'packages/y', link: true },
        'node_modules/a': { version: '1.0.0', license: 'MIT' },
        'node_modules/a/node_modules/b': {
          version: '1.2.3',
          license: 'MIT',
          dev: true,
        },
        'node_modules/@x/y': {
          version: '2.0.0',
          license: 'ISC',
          devOptional: true,
        },
      },
    }),
  ).toEqual({
    rows: [
      { name: 'a', version: '1.0.0', license: 'MIT', dev: false },
      { name: 'b', version: '1.2.3', license: 'MIT', dev: true },
      { name: '@x/y', version: '2.0.0', license: 'ISC', dev: false },
    ],
    problems: [],
  })
})

it('accepts a reviewed package only while its license field is missing', () => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: { 'node_modules/ssh2': { version: '1.17.0' } },
    }).problems,
  ).toEqual([])
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: {
        'node_modules/ssh2': { version: '1.17.0', license: 'SSPL-1.0' },
      },
    }).problems,
  ).toEqual([
    {
      name: 'ssh2',
      version: '1.17.0',
      license: 'SSPL-1.0',
      dev: false,
      reason: 'nicht verträglich',
    },
  ])
})

it('checks the target of a link that is not an own workspace', () => {
  expect(
    checkLockfile({
      lockfileVersion: 3,
      packages: {
        '': { version: '0.1.0', workspaces: ['packages/y'] },
        'vendor/a': { version: '1.0.0', license: 'SSPL-1.0' },
        'node_modules/a': { resolved: 'vendor/a', link: true },
      },
    }).problems,
  ).toEqual([
    {
      name: 'a',
      version: '1.0.0',
      license: 'SSPL-1.0',
      dev: false,
      reason: 'nicht verträglich',
    },
  ])
})
