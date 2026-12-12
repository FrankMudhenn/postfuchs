import { runIdHeader, testServers } from './servers.mjs'

// Runs after Playwright started the servers: checks that every port answers
// with this run's id, so a run never tests against another run's server (#74).
export default async function globalSetup() {
  const { runId, main, ablage, regalStart, notizen } = testServers()
  for (const server of [main, ablage, regalStart, notizen]) {
    for (const url of [server.apiURL, server.baseURL]) {
      const response = await fetch(`${url}/api/status`)
      if (response.headers.get(runIdHeader) !== runId)
        throw new Error(
          `Unter ${url} antwortet ein Testserver, der nicht zu diesem Lauf gehört. Bitte den Lauf neu starten.`,
        )
    }
  }
}
