import { loadDevelopmentEnvironment } from './dev-environment.js'

try {
  loadDevelopmentEnvironment(true)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

await import('./index.js')
