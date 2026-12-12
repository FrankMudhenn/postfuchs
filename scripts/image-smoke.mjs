import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const [step, version, sourceUrl] = process.argv.slice(2)
const testId = process.env.PF_TEST_ID
let stage = 'Aufruf'

async function request(path, options) {
  stage = path
  const starting = path === '/api/status'
  const signal = AbortSignal.timeout(starting ? 30_000 : 10_000)
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:3000${path}`, {
        ...options,
        redirect: 'error',
        signal,
      })
      assert.equal(response.status, 200)
      return response
    } catch (error) {
      // Only wait for the initial listener. Never retry a write.
      if (!starting || error.cause?.code !== 'ECONNREFUSED') throw error
      await delay(250, undefined, { signal })
    }
  }
}

function cookies(response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ')
}

try {
  assert(process.argv.length === 5 && version && sourceUrl)
  assert(step === 'setup' || step === 'verify')
  assert(/^[\da-f]{32}$/iu.test(testId))

  const status = await (await request('/api/status')).json()
  assert.equal(status.status, 'ok')
  assert.equal(status.version, version)
  assert.equal(status.sourceUrl, sourceUrl)
  assert.equal(status.database.ok, true)
  assert.equal(status.analysisConfigured, false)

  const home = await request('/', { headers: { accept: 'text/html' } })
  assert(home.headers.get('content-type')?.startsWith('text/html'))
  const html = await home.text()
  assert(
    html.includes('<title>PostFuchs</title>') && html.includes('id="root"'),
  )

  const setup = step === 'setup'
  const anonymous = await request('/api/auth/session')
  const session = await anonymous.json()
  assert.equal(session.setupRequired, setup)
  assert.equal(session.account, null)
  assert.equal(session.sourceUrl, sourceUrl)
  assert(session.csrfToken)

  const account = {
    username: 'abbildtest',
    password: createHash('sha256')
      .update(`image-smoke:${testId}`)
      .digest('hex'),
  }
  const signedIn = await request(
    setup ? '/api/auth/setup' : '/api/auth/login',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': session.csrfToken,
        cookie: cookies(anonymous),
      },
      body: JSON.stringify(setup ? { ...account, setupCode: testId } : account),
    },
  )
  assert.equal((await signedIn.json()).username, account.username)

  const current = await request('/api/auth/session', {
    headers: { cookie: cookies(signedIn) },
  })
  const authenticated = await current.json()
  assert.equal(authenticated.setupRequired, false)
  assert.equal(authenticated.account.username, account.username)
} catch {
  // Never print response bodies, credentials, cookies or assertion details.
  console.error(`Prüfung des Abbilds bei ${stage} fehlgeschlagen.`)
  process.exitCode = 1
}
