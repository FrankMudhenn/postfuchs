// Ports and identity of the test servers of one browser test run (#74).
// e2e/support/run-e2e.mjs picks free ports and a run id and passes them on in
// the environment; the Playwright config, the workers and the global setup
// read them here.

export const host = '127.0.0.1'

/** Header with which the test servers name the run they belong to. */
export const runIdHeader = 'x-postfuchs-test-run'

/** Environment variables for the ports, set by run-e2e.mjs. */
export const portVariables = {
  api: 'POSTFUCHS_E2E_API_PORT',
  web: 'POSTFUCHS_E2E_WEB_PORT',
  ablageApi: 'POSTFUCHS_E2E_ABLAGE_API_PORT',
  ablageWeb: 'POSTFUCHS_E2E_ABLAGE_WEB_PORT',
  regalStartApi: 'POSTFUCHS_E2E_REGAL_START_API_PORT',
  regalStartWeb: 'POSTFUCHS_E2E_REGAL_START_WEB_PORT',
  notizenApi: 'POSTFUCHS_E2E_NOTIZEN_API_PORT',
  notizenWeb: 'POSTFUCHS_E2E_NOTIZEN_WEB_PORT',
  webseiteApi: 'POSTFUCHS_E2E_WEBSEITE_API_PORT',
  webseiteWeb: 'POSTFUCHS_E2E_WEBSEITE_WEB_PORT',
  webseiteEnApi: 'POSTFUCHS_E2E_WEBSEITE_EN_API_PORT',
  webseiteEnWeb: 'POSTFUCHS_E2E_WEBSEITE_EN_WEB_PORT',
}

function readPort(variable) {
  const value = process.env[variable]
  const port = Number(value)
  if (value === undefined || !/^\d+$/u.test(value) || port < 1 || port > 65_535)
    throw new Error(
      `${variable} fehlt oder ist keine Portnummer. Bitte die Browser-Tests mit \`npm run test:e2e\` starten.`,
    )
  return port
}

/**
 * Addresses of the test servers, each with its own data.
 */
export function testServers() {
  const runId = process.env.POSTFUCHS_E2E_RUN_ID
  if (!runId)
    throw new Error(
      'POSTFUCHS_E2E_RUN_ID fehlt. Bitte die Browser-Tests mit `npm run test:e2e` starten.',
    )
  const server = (apiVariable, webVariable) => {
    const apiPort = readPort(apiVariable)
    const webPort = readPort(webVariable)
    return {
      apiPort,
      webPort,
      apiURL: `http://${host}:${apiPort}`,
      baseURL: `http://${host}:${webPort}`,
    }
  }
  return {
    runId,
    main: server(portVariables.api, portVariables.web),
    ablage: server(portVariables.ablageApi, portVariables.ablageWeb),
    regalStart: server(
      portVariables.regalStartApi,
      portVariables.regalStartWeb,
    ),
    notizen: server(portVariables.notizenApi, portVariables.notizenWeb),
    webseite: server(portVariables.webseiteApi, portVariables.webseiteWeb),
    webseiteEn: server(
      portVariables.webseiteEnApi,
      portVariables.webseiteEnWeb,
    ),
  }
}
