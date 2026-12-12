import { describe, expect, it } from 'vitest'
import { findInterna } from './check-interna.mjs'

describe('findInterna', () => {
  it('reports concrete addresses from all three private networks', () => {
    const text = [
      'NAS at 10.1.2.3',
      'router 192.168.178.1',
      'other 172.20.1.9',
      'example 192.0.2.26',
      'public 8.8.8.8',
    ].join('\n')
    expect(findInterna('docs/x.md', text)).toEqual([
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'private-address',
        text: '10.1.2.3',
      },
      {
        path: 'docs/x.md',
        line: 2,
        rule: 'private-address',
        text: '192.168.178.1',
      },
      {
        path: 'docs/x.md',
        line: 3,
        rule: 'private-address',
        text: '172.20.1.9',
      },
    ])
  })

  it('does not take addresses outside the private networks', () => {
    const text = 'version 110.1.2.3, 172.32.0.1, 192.169.0.1, 1.10.0.0.5'
    expect(findInterna('docs/x.md', text)).toEqual([])
  })

  it('reports words of the working setup in any case', () => {
    const text = 'Der Operator legt Worktrees an.\nCopilot und codex prüfen.'
    expect(findInterna('README.md', text)).toEqual([
      { path: 'README.md', line: 1, rule: 'workflow-word', text: 'Operator' },
      { path: 'README.md', line: 1, rule: 'workflow-word', text: 'Worktrees' },
      { path: 'README.md', line: 2, rule: 'workflow-word', text: 'Copilot' },
      { path: 'README.md', line: 2, rule: 'workflow-word', text: 'codex' },
    ])
  })

  it('lets through only the listed word in the listed file', () => {
    const text = 'Codex sandbox, Copilot review'
    expect(findInterna('AGENTS.md', text)).toEqual([
      { path: 'AGENTS.md', line: 1, rule: 'workflow-word', text: 'Copilot' },
    ])
    expect(findInterna('docs/konzept.md', text)).toEqual([
      {
        path: 'docs/konzept.md',
        line: 1,
        rule: 'workflow-word',
        text: 'Codex',
      },
      {
        path: 'docs/konzept.md',
        line: 1,
        rule: 'workflow-word',
        text: 'Copilot',
      },
    ])
  })

  it('lets everything of a rule through for an entry with *', () => {
    expect(
      findInterna('scripts/check-interna.test.ts', 'Operator at 10.0.0.1'),
    ).toEqual([])
  })

  it('records which entries let a finding through', () => {
    const used = new Set<{ path: string; rule: string; text: string }>()
    findInterna('AGENTS.md', 'Codex and codex', used)
    expect([...used]).toEqual([
      { path: 'AGENTS.md', rule: 'workflow-word', text: 'codex' },
    ])
  })

  it('reports private IPv6 addresses and home network host names', () => {
    const text = 'NAS fd12:3456::42 or nas-keller.local, not 2001:db8::1'
    expect(findInterna('docs/x.md', text)).toEqual([
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'private-ipv6',
        text: 'fd12:3456::42',
      },
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'local-hostname',
        text: 'nas-keller.local',
      },
    ])
  })

  it('reports e-mail addresses outside the example domains', () => {
    const text = [
      'Schreib an jemand@posteo.de oder max.muster+post@mail.example.de',
      'Beispiel anna@caldav.example, x@example.org, kontakt@swm.example',
      'SSH aes128-gcm@openssh.com, curve25519-sha256@libssh.org',
      'Schreib an maintainer@openssh.com oder an x@example.com.',
      'aber nicht x@example.com.de',
    ].join('\n')
    expect(findInterna('docs/x.md', text)).toEqual([
      { path: 'docs/x.md', line: 1, rule: 'email', text: 'jemand@posteo.de' },
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'email',
        text: 'max.muster+post@mail.example.de',
      },
      {
        path: 'docs/x.md',
        line: 4,
        rule: 'email',
        text: 'maintainer@openssh.com',
      },
      { path: 'docs/x.md', line: 5, rule: 'email', text: 'x@example.com.de' },
    ])
  })

  it('reports personal home directories, not generic accounts', () => {
    const text = [
      'cd /home/anna/Daten/postfuchs',
      'open /Users/max/Desktop',
      'HOME=/home/test, FTP /home/postfuchs, image /home/node.',
      'cd /home/test-anna and /home/user.max',
      '"C:\\\\Users\\\\frank\\\\Dokumente"',
      'https://example.com/home/news',
    ].join('\n')
    expect(findInterna('docs/x.md', text)).toEqual([
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'home-directory',
        text: '/home/anna',
      },
      {
        path: 'docs/x.md',
        line: 2,
        rule: 'home-directory',
        text: '/Users/max',
      },
      {
        path: 'docs/x.md',
        line: 4,
        rule: 'home-directory',
        text: '/home/test-anna',
      },
      {
        path: 'docs/x.md',
        line: 4,
        rule: 'home-directory',
        text: '/home/user.max',
      },
      {
        path: 'docs/x.md',
        line: 5,
        rule: 'home-directory',
        text: 'C:\\\\Users\\\\frank',
      },
    ])
  })

  it('reports a self-hosted CI machine, also in the CI workflow', () => {
    const text = 'runs-on: [self-hosted, mein-rechner]'
    const path = '.github/workflows/ci.yml'
    expect(findInterna(path, text)).toEqual([
      { path, line: 1, rule: 'own-runner', text: 'self-hosted' },
    ])
  })

  it('reports review rounds and helper agents', () => {
    const text = 'Nach der Review-Runde, final review, subagent'
    expect(findInterna('README.md', text)).toEqual([
      {
        path: 'README.md',
        line: 1,
        rule: 'workflow-word',
        text: 'Review-Runde',
      },
      {
        path: 'README.md',
        line: 1,
        rule: 'workflow-word',
        text: 'final review',
      },
      { path: 'README.md', line: 1, rule: 'workflow-word', text: 'subagent' },
    ])
  })

  it('reports credentials without showing them', () => {
    const text = [
      `key sk-ant-api03-${'Ab1_'.repeat(20)}`,
      `token ghp_${'a1B2'.repeat(9)}`,
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      `openai sk-proj-${'x9Y8'.repeat(12)}`,
      'test key sk-ant-erfundener-testschluessel-1234',
      '-----BEGIN PGP PRIVATE KEY BLOCK-----',
      `aws ASIA${'QZ7W'.repeat(4)}, google AIza${'Kp3_'.repeat(8)}abc`,
    ].join('\n')
    const findings = findInterna('docs/x.md', text)
    expect(findings).toEqual([
      { path: 'docs/x.md', line: 1, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 2, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 3, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 4, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 6, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 7, rule: 'credential', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 7, rule: 'credential', text: '(verdeckt)' },
    ])
    expect(JSON.stringify(findings)).not.toContain('Ab1_')
    expect(JSON.stringify(findings)).not.toContain('a1B2')
    expect(JSON.stringify(findings)).not.toContain('Kp3_')
  })

  it('hides everything on a line with a password in an address', () => {
    const text = [
      'https://anna:' + 'Geheim-Wort-1@nas.firma.de/dav',
      'test https://anna:geheim@caldav.example/ and https://u:p@git.example.org',
      'Satzende https://u:p@example.com.',
      `git https://x-access-token:ghp_${'a1B2'.repeat(9)}` + '@github.com/o/r',
    ].join('\n')
    const findings = findInterna('docs/x.md', text)
    expect(findings).toEqual([
      { path: 'docs/x.md', line: 1, rule: 'email', text: '(verdeckt)' },
      {
        path: 'docs/x.md',
        line: 1,
        rule: 'url-credential',
        text: '(verdeckt)',
      },
      { path: 'docs/x.md', line: 4, rule: 'email', text: '(verdeckt)' },
      { path: 'docs/x.md', line: 4, rule: 'credential', text: '(verdeckt)' },
      {
        path: 'docs/x.md',
        line: 4,
        rule: 'url-credential',
        text: '(verdeckt)',
      },
    ])
    expect(JSON.stringify(findings)).not.toContain('Geheim')
    expect(JSON.stringify(findings)).not.toContain('a1B2')
  })

  it('lets every rule but credentials through for an entry with rule *', () => {
    expect(
      findInterna(
        'scripts/check-interna.mjs',
        'Operator at 10.0.0.1, /home/anna, jemand@posteo.de, self-hosted',
      ),
    ).toEqual([])
    expect(
      findInterna('scripts/check-interna.test.ts', `ghp_${'a1B2'.repeat(9)}`),
    ).toEqual([
      {
        path: 'scripts/check-interna.test.ts',
        line: 1,
        rule: 'credential',
        text: '(verdeckt)',
      },
    ])
  })
})
