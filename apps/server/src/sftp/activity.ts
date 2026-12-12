import type {
  Intake,
  ScannerHandshake,
  scannerProblems,
} from '@postfuchs/shared'

export type ScannerProblemKind = (typeof scannerProblems)[number]

export type ScannerProblem = {
  kind: ScannerProblemKind
  folder: Intake | null
  /** Raw name the scanner sent; shown cleaned up, never logged. */
  name: Buffer | null
  since: Date
  count: number
}

/** Problems about signing in, cleared by the next successful login. */
const loginProblems: ReadonlySet<ScannerProblemKind> = new Set([
  'scanner-login-failed',
  'scanner-account-disabled',
  'scanner-login-blocked',
  'scanner-negotiation-failed',
])

/** How long a problem stays on the page after it last happened. */
export const problemLifetimeMs = 24 * 60 * 60 * 1000
const maxProblems = 20

/**
 * What the SFTP receiver tells the status page (#17, #68): failed logins and
 * refused files, without any letter content, plus the methods of the latest
 * connection for the settings page. In memory only, like the other problems
 * of the ingestion: a restart starts from scratch.
 */
export class ScannerActivity {
  private problems: (ScannerProblem & { last: Date })[] = []
  private handshake: ScannerHandshake | null = null

  constructor(private readonly now: () => Date = () => new Date()) {}

  report(
    kind: ScannerProblemKind,
    details: { folder?: Intake; name?: Buffer } = {},
  ) {
    const now = this.now()
    this.expire(now)
    const folder = details.folder ?? null
    const name = details.name ?? null
    const same = this.problems.find(
      (problem) =>
        problem.kind === kind &&
        problem.folder === folder &&
        (problem.name === null
          ? name === null
          : name !== null && problem.name.equals(name)),
    )
    if (same) {
      same.count += 1
      same.last = now
      return
    }
    this.problems.push({ kind, folder, name, since: now, last: now, count: 1 })
    // The oldest go first; the page shows at most a few anyway.
    if (this.problems.length > maxProblems) this.problems.shift()
  }

  /** A scanner signed in: earlier login problems are solved. */
  loginSucceeded() {
    this.problems = this.problems.filter(({ kind }) => !loginProblems.has(kind))
  }

  current(): ScannerProblem[] {
    this.expire(this.now())
    return this.problems.map(({ kind, folder, name, since, count }) => ({
      kind,
      folder,
      name,
      since,
      count,
    }))
  }

  recordHandshake(handshake: ScannerHandshake) {
    this.handshake = handshake
  }

  lastHandshake() {
    return this.handshake
  }

  private expire(now: Date) {
    this.problems = this.problems.filter(
      ({ last }) => now.getTime() - last.getTime() < problemLifetimeMs,
    )
  }
}
