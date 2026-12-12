import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The header (buildHeader in @postfuchs/shared) names only the build, nothing
// else about the server, so it is sent without sign-in too (#102).
export { buildHeader } from '@postfuchs/shared'

const buildPattern = /^[A-Za-z0-9._-]{1,64}$/

/**
 * Reads the build id that the web build writes to build.json (see
 * apps/web/vite.config.ts). Undefined without a built web app (development)
 * or with an unexpected file, so the server never sends a header it made up.
 */
export function readBuildId(webRoot: string): string | undefined {
  let content: unknown
  try {
    content = JSON.parse(readFileSync(join(webRoot, 'build.json'), 'utf8'))
  } catch {
    return undefined
  }
  if (typeof content !== 'object' || content === null || !('build' in content))
    return undefined
  const { build } = content
  return typeof build === 'string' && buildPattern.test(build)
    ? build
    : undefined
}
