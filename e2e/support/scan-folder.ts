import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlive } from './run-dirs.mjs'

function runIdOf(directory: string) {
  try {
    return readFileSync(join(directory, 'run-id'), 'utf8')
  } catch {
    return null
  }
}

/**
 * The scan folder of this run's main test server (start-server.mjs keeps its
 * folders in e2e/.run/<pid> and writes the run id there). A server left over
 * from an aborted run in this worktree has another run id (#178).
 */
export function scanFolder() {
  const parent = fileURLToPath(new URL('../.run/', import.meta.url))
  const runId = process.env.POSTFUCHS_E2E_RUN_ID
  const running = readdirSync(parent).filter((entry) => {
    const pid = Number(entry)
    return (
      Number.isInteger(pid) &&
      pid > 0 &&
      isAlive(pid) &&
      runId !== undefined &&
      runIdOf(join(parent, entry)) === runId
    )
  })
  if (running.length !== 1)
    throw new Error('Der Scan-Ordner des Testservers wurde nicht gefunden.')
  return join(parent, running[0]!, 'scan')
}
