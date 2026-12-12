// Exact names only. None of the variables required by the test runners and
// fixtures match the filter below.
const allowedNames = new Set([])
const secretName = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/iu
// Read by the provider SDKs; a header there can carry a key.
const deniedNames = new Set([
  'OPENAI_CUSTOM_HEADERS',
  'ANTHROPIC_CUSTOM_HEADERS',
])

/** @param {NodeJS.ProcessEnv} environment */
export function sanitizeTestEnvironment(environment) {
  return Object.fromEntries(
    Object.keys(environment)
      .filter(
        (name) =>
          !deniedNames.has(name) &&
          (allowedNames.has(name) || !secretName.test(name)),
      )
      .map((name) => [name, environment[name]]),
  )
}

export function sanitizeTestProcessEnvironment() {
  const sanitized = sanitizeTestEnvironment(process.env)
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(sanitized, name)) delete process.env[name]
  }
}
