import { runIdHeader, testServers } from '../support/servers.mjs'

// Check both households before taking pictures.
export default async function globalSetup() {
  const { runId, webseite, webseiteEn } = testServers()
  for (const url of [
    webseite.apiURL,
    webseite.baseURL,
    webseiteEn.apiURL,
    webseiteEn.baseURL,
  ]) {
    const response = await fetch(`${url}/api/status`)
    if (response.headers.get(runIdHeader) !== runId)
      throw new Error(
        `Unter ${url} antwortet ein Testserver, der nicht zu diesem Lauf gehört. Bitte den Lauf neu starten.`,
      )
  }
}
