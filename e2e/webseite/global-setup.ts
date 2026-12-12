import { runIdHeader, testServers } from '../support/servers.mjs'

// Like e2e/support/global-setup.ts, for the one server of the website pictures.
export default async function globalSetup() {
  const { runId, webseite } = testServers()
  for (const url of [webseite.apiURL, webseite.baseURL]) {
    const response = await fetch(`${url}/api/status`)
    if (response.headers.get(runIdHeader) !== runId)
      throw new Error(
        `Unter ${url} antwortet ein Testserver, der nicht zu diesem Lauf gehört. Bitte den Lauf neu starten.`,
      )
  }
}
