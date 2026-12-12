#!/usr/bin/env node
// Guard for a public repository: reports concrete addresses from private
// networks, home network host names, personal home directories, e-mail
// addresses outside example domains, credentials, the self-hosted CI machine
// and words of the private working setup (agent orchestration, review
// tooling) in tracked files. Example addresses belong to 192.0.2.0/24
// (RFC 5737). Known, intended occurrences are listed in `allowed` with a
// reason. Credentials are never printed, only where they are.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'

export const rules = [
  {
    name: 'private-address',
    description: 'konkrete Adresse aus einem privaten Netz',
    pattern: new RegExp(
      `(?<![\\d.])(?:10\\.${octet}|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168)\\.${octet}\\.${octet}(?![\\d.]*\\d)`,
      'gu',
    ),
  },
  {
    name: 'private-ipv6',
    description: 'Adresse aus einem privaten IPv6-Netz',
    pattern: /(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f:]*[0-9a-f](?![\w:])/giu,
  },
  {
    name: 'local-hostname',
    description: 'Rechnername aus dem Heimnetz',
    pattern:
      /\b[a-z0-9][\w-]*\.(?:local|lan|fritz\.box|home\.arpa)\b(?!\.\w)/giu,
  },
  {
    name: 'workflow-word',
    description: 'Wort der privaten Arbeitsweise',
    pattern:
      /\b(?:operator(?:s|en|in)?|worktrees?|copilot|codex|komla|nachtbetrieb|kontingents?|unteragent(?:en)?|sub-?agents?|claude-sitzung(?:en)?|ultra-?review|review[- ]?(?:runden?|rounds?)|(?:final|pre)[- ]review)\b/giu,
  },
  {
    name: 'own-runner',
    description: 'Hinweis auf den eigenen CI-Rechner',
    pattern: /\bself-hosted\b/giu,
  },
  {
    name: 'home-directory',
    description: 'persönliches Home-Verzeichnis',
    // Generic account names of containers, CI machines and tests are fine.
    // Paths inside a URL (example.com/home/news) are not meant.
    pattern:
      /(?:(?<![\w.-])\/home\/|(?<![\w.-])\/Users\/|[A-Z]:(?:\\{1,2})Users\\{1,2})(?!(?:postfuchs|test|node|runner|user|example)(?!\.?[\w-]))[a-z_][\w.-]*/giu,
  },
  {
    name: 'email',
    description: 'E-Mail-Adresse außerhalb der Beispiel-Domains',
    // Example domains (RFC 2606, RFC 6761) are fine, also before a full stop.
    pattern:
      /\b[\w.%+-]+@(?!(?:[\w-]+\.)*(?:example(?:\.(?:org|com|net))?|test|invalid|localhost)(?!\.?[\w-]))[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/giu,
    // The SSH algorithm and extension names PostFuchs uses look like
    // addresses at openssh.com and libssh.org; only these exact names pass.
    except:
      /^(?:(?:aes(?:128|256)-gcm|chacha20-poly1305|hmac-sha2-(?:256|512)-etm|fsync|posix-rename)@openssh\.com|curve25519-sha256@libssh\.org)$/u,
  },
  {
    name: 'credential',
    description: 'Zugangsdaten oder privater Schlüssel',
    // Real Anthropic keys are about 100 characters long; the invented test
    // keys stay far below 60.
    pattern:
      /sk-ant-[\w-]{60,}|\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{45,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/gu,
    hidden: true,
  },
  {
    name: 'url-credential',
    description: 'Benutzername und Passwort in einer Adresse',
    // Invented logins for example domains are fine, as for e-mail.
    pattern:
      /\b[a-z][\w+.-]*:\/\/[^\s/@:]+:[^\s/@]+@(?!(?:[\w-]+\.)*(?:example(?:\.(?:org|com|net))?|test|invalid|localhost)(?!\.?[\w-]))/giu,
    hidden: true,
  },
]

/**
 * Intended occurrences: the file, the rule (`*` for any) and the exact matched
 * text (case-insensitive, `*` for any) that may appear there. A full run also
 * reports entries that no longer match anything.
 */
const A = 'private-address'
const W = 'workflow-word'
export const allowed = [
  // Public contact in both legal notices and the independent test expectation.
  ['site/index.html', 'email', 'postfuchs@dev0.cloud'],
  ['site/en/index.html', 'email', 'postfuchs@dev0.cloud'],
  ['scripts/site.test.ts', 'email', 'postfuchs@dev0.cloud'],
  // Technical facts about the Codex sandbox and the rules for coding agents.
  ['AGENTS.md', W, 'codex'],
  ['CLAUDE.md', W, 'codex'],
  ['docs/browser-tests.md', W, 'codex'],
  ['playwright.config.ts', W, 'codex'],
  ['e2e/support/sandbox.mjs', W, 'codex'],
  ['e2e/support/sandbox.test.ts', W, 'codex'],
  ['e2e/support/run-lock.mjs', W, 'codex'],
  ['.dockerignore', W, 'codex'],
  // The license text from gnu.org must stay verbatim ("network server operator").
  ['LICENSE', W, 'operator'],
  // This guard and its test.
  ['scripts/check-interna.mjs', '*', '*'],
  ['scripts/check-interna.test.ts', '*', '*'],
  // The guard and its test name key markers; `*` does not cover credentials.
  ...[
    ['scripts/check-interna.mjs', '-----BEGIN PRIVATE KEY-----'],
    ['scripts/check-interna.mjs', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ['scripts/check-interna.mjs', '-----BEGIN PGP PRIVATE KEY BLOCK-----'],
    ['scripts/check-interna.test.ts', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ['scripts/check-interna.test.ts', '-----BEGIN PGP PRIVATE KEY BLOCK-----'],
  ].map(([path, text]) => [path, 'credential', text]),
  // Generated test keys for invented hosts (nas.example, caldav.example).
  ...[
    'backup-tls/abgelaufen-key.pem',
    'backup-tls/anderes-key.pem',
    'backup-tls/gueltig-key.pem',
    'backup-tls/selbst-key.pem',
    'caldav/key.pem',
  ].map((file) => [
    `apps/server/test/fixtures/${file}`,
    'credential',
    '-----BEGIN PRIVATE KEY-----',
  ]),
  // A broken key ("kaputt") that the key generator is made to return.
  [
    'apps/server/test/sftp-host-keys.test.ts',
    'credential',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
  ],
  // The browser test lock names the checkout (git worktree) holding it.
  ['e2e/support/run-lock.mjs', W, 'worktree'],
  ['e2e/support/run-lock.mjs', W, 'worktrees'],
  ['e2e/support/run-lock.test.ts', W, 'worktree'],
  ['e2e/support/run-e2e.mjs', W, 'worktree'],
  ['e2e/support/run-e2e.mjs', W, 'worktrees'],
  ['e2e/support/run-dirs.mjs', W, 'worktree'],
  ['e2e/support/scan-folder.ts', W, 'worktree'],
  // Search operators and the person operating a server, not the workflow.
  ['apps/server/src/database.ts', W, 'operator'],
  ['apps/server/src/documents/queries.ts', W, 'operators'],
  ['apps/server/test/notes.test.ts', W, 'operators'],
  // The private networks themselves in the home network check, and its test.
  ['apps/server/src/backup/home-network.ts', A, '*'],
  ['apps/server/src/caldav/address.ts', A, '*'],
  // Invented 10/8 input for both native and IPv4-mapped IPv6 classification.
  ['apps/server/test/backup-run.test.ts', A, '10.123.45.67'],
  ['apps/server/test/backup-run.test.ts', A, '192.168.1.5'],
  ['apps/server/test/backup-run.test.ts', A, '172.31.255.1'],
  ['apps/server/test/backup-run.test.ts', 'private-ipv6', 'fd12:3456::1'],
  // Fixed, synthetic inputs for the CalDAV address classification tests.
  ['apps/server/test/caldav-address.test.ts', A, '10.1.2.3'],
  ['apps/server/test/caldav-address.test.ts', A, '172.20.0.1'],
  ['apps/server/test/caldav-address.test.ts', A, '192.168.1.5'],
  ['apps/server/test/caldav-address.test.ts', A, '192.168.0.9'],
  ['apps/server/test/caldav-address.test.ts', 'private-ipv6', 'fd12:3456::1'],
  // The well-known cloud metadata address is blocked, tested and documented.
  ['apps/server/src/caldav/address.ts', 'private-ipv6', 'fd00:ec2::254'],
  ['apps/server/test/caldav-address.test.ts', 'private-ipv6', 'fd00:ec2::254'],
  ['docs/architektur.md', 'private-ipv6', 'fd00:ec2::254'],
  // An invented host name in the backup tests.
  ['apps/server/test/backup-service.test.ts', 'local-hostname', 'nas.local'],
].map(([path, rule, text]) => ({ path, rule, text }))

function allowingEntry(path, rule, text) {
  return allowed.find(
    (entry) =>
      entry.path === path &&
      // `*` never lets a credential through: those are listed one by one.
      (entry.rule === rule ||
        (entry.rule === '*' && !rules.find((r) => r.name === rule)?.hidden)) &&
      (entry.text === '*' || entry.text.toLowerCase() === text.toLowerCase()),
  )
}

/** Stands in for a credential, which never appears in the output. */
export const hiddenText = '(verdeckt)'

/**
 * Returns every finding in one file that is not listed in `allowed`. Entries
 * of `allowed` that let a finding through are added to `used`, if given.
 */
export function findInterna(path, content, used) {
  const findings = []
  content.split('\n').forEach((line, index) => {
    const lineFindings = []
    let hideLine = false
    for (const rule of rules) {
      for (const match of line.matchAll(rule.pattern)) {
        if (rule.except?.test(match[0])) continue
        const entry = allowingEntry(path, rule.name, match[0])
        if (entry) used?.add(entry)
        else {
          // A credential can also look like part of another finding (a
          // password before the @ of an address), so its whole line is hidden.
          if (rule.hidden) hideLine = true
          lineFindings.push({
            path,
            line: index + 1,
            rule: rule.name,
            text: match[0],
          })
        }
      }
    }
    for (const finding of lineFindings) {
      findings.push(hideLine ? { ...finding, text: hiddenText } : finding)
    }
  })
  return findings
}

const skipped = new Set(['package-lock.json'])
// Environment files may hold credentials; they are named, never opened.
const isEnvFile = (path) =>
  /(^|\/)\.env(\.|$)/u.test(path) && !path.endsWith('.env.example')

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path && !skipped.has(path))
  const findings = []
  const used = new Set()
  for (const path of files) {
    if (isEnvFile(path)) continue
    let buffer
    try {
      buffer = readFileSync(join(root, path))
    } catch (error) {
      if (error.code === 'ENOENT') continue // deleted, not yet committed
      throw error
    }
    if (buffer.includes(0)) continue // binary file
    findings.push(...findInterna(path, buffer.toString('utf8'), used))
  }
  const unused = allowed.filter((entry) => !used.has(entry))
  for (const finding of findings) {
    const rule = rules.find((entry) => entry.name === finding.rule)
    console.error(
      `${finding.path}:${finding.line}: ${rule.description}: „${finding.text}“`,
    )
  }
  for (const entry of unused) {
    console.error(
      `Ausnahme ohne Fundstelle, bitte aus scripts/check-interna.mjs entfernen: ${entry.path}, ${entry.rule}, „${entry.text}“`,
    )
  }
  if (findings.length === 0 && unused.length === 0) {
    console.log(
      `Keine privaten Angaben gefunden (${files.length} Dateien geprüft).`,
    )
    return
  }
  if (findings.length > 0) {
    console.error(
      `\n${findings.length} Fundstellen. Beispieladressen aus 192.0.2.0/24 oder Platzhalter nehmen; ` +
        'beabsichtigte Stellen in scripts/check-interna.mjs unter `allowed` eintragen.',
    )
  }
  process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
