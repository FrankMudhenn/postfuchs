import {
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { InjectOptions } from 'fastify'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { receiveUpload } from '../src/documents/upload.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeHeic, fakeJpeg, fakePng, photoBundle } from './photo-fixtures.js'

/** Everything in a folder, hidden partial uploads included. */
const entries = (directory: string) =>
  readdirSync(directory).filter((name) => name !== '.postfuchs-uebergabe')

async function start(config = loadConfig(tempEnvironment())) {
  const app = buildApp(config, { enabled: false })
  onTestFinished(() => app.close())
  await app.ready()
  const cookies: Record<string, string> = {}
  let token = ''
  // The account the page belongs to, named on API requests like the web client (#209).
  let accountId: number | undefined
  async function send(
    method: NonNullable<InjectOptions['method']>,
    url: string,
    options: {
      payload?: InjectOptions['payload']
      headers?: Record<string, string>
      csrf?: boolean
      signedIn?: boolean
    } = {},
  ) {
    const { csrf = true, signedIn = true } = options
    const response = await app.inject({
      method,
      url,
      payload: options.payload,
      cookies: signedIn ? cookies : {},
      headers: {
        ...(signedIn &&
        accountId !== undefined &&
        !['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
          url,
        )
          ? { 'x-postfuchs-account': String(accountId) }
          : {}),
        ...(csrf ? { 'x-csrf-token': token } : {}),
        ...options.headers,
      },
    })
    for (const cookie of response.cookies) cookies[cookie.name] = cookie.value
    return response
  }
  const refresh = async () => {
    const data = (await send('GET', '/api/auth/session')).json<{
      csrfToken: string
      account: { id: number } | null
    }>()
    token = data.csrfToken
    accountId = data.account?.id
  }
  await refresh()
  expect(
    (
      await send('POST', '/api/auth/setup', {
        payload: {
          setupCode: testSetupCode,
          username: 'foto.test',
          password: 'synthetic-account-password-1',
        },
      })
    ).statusCode,
  ).toBe(200)
  await refresh()
  const upload = (
    payload: Buffer,
    query = '',
    headers: Record<string, string> = {},
  ) =>
    send('POST', `/api/uploads/fotos${query}`, {
      payload,
      headers: { 'content-type': 'application/x-tar', ...headers },
    })
  return { config, send, upload }
}

const first = fakeJpeg(2480, 3508, 'Erste Seite')
const second = fakePng(2480, 3508, 'Zweite Seite')
const third = fakeJpeg(3508, 2480, 'Dritte Seite')

describe('photo upload', () => {
  it('puts the photos of one letter into the scan folder unchanged, under a safe name', async () => {
    const context = await start()
    const bundle = photoBundle([
      { bytes: first },
      { bytes: second, rotation: 180 },
      { bytes: third },
    ])
    const response = await context.upload(bundle, '', {
      'x-file-name': encodeURIComponent('../Fotos vom 22.11.2026'),
    })
    expect(response.statusCode).toBe(202)
    const { fileName, source } = response.json<{
      fileName: string
      source: string
    }>()
    expect(source).toBe('scan')
    expect(fileName).toMatch(/^Fotos vom 22\.11\.2026-[0-9a-f]{8}\.tar$/u)
    expect(entries(context.config.scanDir)).toEqual([fileName])
    expect(
      readFileSync(join(context.config.scanDir, fileName)).equals(bundle),
    ).toBe(true)
    expect(entries(context.config.scanPrivateDir)).toEqual([])
  })

  it('puts private photos into the private scan folder only', async () => {
    const context = await start()
    const bundle = photoBundle([{ bytes: first }])
    const response = await context.upload(bundle, '?privat=1')
    expect(response.statusCode).toBe(202)
    expect(response.json<{ source: string }>().source).toBe('privat')
    expect(entries(context.config.scanDir)).toEqual([])
    const [name] = entries(context.config.scanPrivateDir)
    expect(
      readFileSync(join(context.config.scanPrivateDir, name!)).equals(bundle),
    ).toBe(true)
  })

  it('refuses anything but exactly privat=1 as a choice', async () => {
    const context = await start()
    for (const query of [
      '?privat=0',
      '?privat=true',
      '?privat=1&privat=1',
      '?ziel=altbestand',
    ]) {
      const response = await context.upload(
        photoBundle([{ bytes: first }]),
        query,
      )
      expect(response.statusCode, query).toBe(400)
    }
    expect(entries(context.config.scanDir)).toEqual([])
    expect(entries(context.config.scanPrivateDir)).toEqual([])
  })

  const refusals: [
    string,
    () => Buffer,
    number,
    string,
    { code: string; params?: Record<string, number> },
  ][] = [
    [
      'a PDF disguised as the second photo',
      () => photoBundle([{ bytes: first }, { bytes: textPdf(['Kein Foto']) }]),
      415,
      'Foto 2: Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.',
      { code: 'photo-not-image', params: { page: 2 } },
    ],
    [
      'a PNG named as a JPEG inside the bundle',
      // The content decides, not the name inside the bundle.
      () => photoBundleWithWrongFormat(),
      415,
      'Foto 1: Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.',
      { code: 'photo-not-image', params: { page: 1 } },
    ],
    [
      'a HEIC photo',
      () => photoBundle([{ bytes: fakeHeic }]),
      415,
      'Foto 1: HEIC-Fotos kann PostFuchs noch nicht lesen. Stell die Kamera am Handy auf JPEG um („Kompatibel“ statt „Hohe Effizienz“) oder wähle ein anderes Foto.',
      { code: 'photo-heic', params: { page: 1 } },
    ],
    [
      'a tiny photo claiming a gigantic picture',
      () =>
        photoBundle([
          { bytes: first },
          { bytes: fakePng(30_000, 30_000, 'Bombe') },
        ]),
      413,
      'Foto 2: Das Foto hat zu viele Bildpunkte. Erlaubt sind höchstens 50 Megapixel.',
      { code: 'photo-too-many-pixels', params: { page: 2, maxMegapixels: 50 } },
    ],
    [
      'a photo larger than 25 MB',
      () =>
        photoBundle([
          {
            bytes: Buffer.concat([
              fakeJpeg(4000, 3000, 'Groß'),
              Buffer.alloc(25 * 1024 * 1024),
            ]),
          },
        ]),
      413,
      'Foto 1: Das Foto ist zu groß. Erlaubt sind höchstens 25 MB je Foto.',
      { code: 'photo-too-large', params: { page: 1, maxMb: 25 } },
    ],
    [
      'more than 20 photos',
      () => photoBundle(Array.from({ length: 21 }, () => ({ bytes: first }))),
      413,
      'Ein Brief darf höchstens 20 Fotos haben.',
      { code: 'too-many-photos', params: { maxPages: 20 } },
    ],
    [
      'a single photo instead of a bundle',
      () => Buffer.concat([first, Buffer.alloc(1024)]),
      415,
      'Die Fotos sind nicht vollständig angekommen. Bitte versuche es noch einmal.',
      { code: 'incomplete-photos' },
    ],
    [
      'a cut-off bundle',
      () =>
        photoBundle([{ bytes: first }, { bytes: second }]).subarray(0, 1536),
      415,
      'Die Fotos sind nicht vollständig angekommen. Bitte versuche es noch einmal.',
      { code: 'incomplete-photos' },
    ],
  ]

  for (const [problem, payload, status, message, fields] of refusals) {
    it(`refuses ${problem} with a clear message and keeps working`, async () => {
      const context = await start()
      const response = await context.upload(payload())
      expect(response.statusCode).toBe(status)
      expect(response.json<unknown>()).toEqual({ message, ...fields })
      // Nothing is left behind, not even a partial file.
      expect(entries(context.config.scanDir)).toEqual([])
      // The service is not disturbed: the next upload goes through.
      const next = await context.upload(photoBundle([{ bytes: first }]))
      expect(next.statusCode).toBe(202)
    })
  }

  it('accepts the bundle type with a parameter', async () => {
    const context = await start()
    const response = await context.upload(photoBundle([{ bytes: first }]), '', {
      'content-type': 'application/x-tar; charset=binary',
    })
    expect(response.statusCode).toBe(202)
  })

  it('refuses photos with a clear message while the scan folder cannot take letters', async () => {
    const config = loadConfig(tempEnvironment())
    // A foreign file where the handover folder belongs (#17).
    writeFileSync(join(config.scanDir, '.postfuchs-uebergabe'), 'fremd')
    const context = await start(config)
    const response = await context.upload(photoBundle([{ bytes: first }]))
    expect(response.statusCode).toBe(503)
    expect(response.json<unknown>()).toEqual({
      code: 'intake-blocked',
      params: { handoverDirectory: '.postfuchs-uebergabe' },
      message:
        'PostFuchs kann aus diesem Eingangsordner gerade keine Briefe übernehmen, weil er dort nicht schreiben darf oder sein Übergabeordner „.postfuchs-uebergabe“ unbrauchbar ist. Bitte prüfe die Rechte des Ordners.',
    })
    expect(readdirSync(config.scanDir)).toEqual(['.postfuchs-uebergabe'])
  })

  it('accepts only the bundle type, and only signed in with the CSRF token', async () => {
    const context = await start()
    const bundle = photoBundle([{ bytes: first }])
    const asPdf = await context.send('POST', '/api/uploads/fotos', {
      payload: bundle,
      headers: { 'content-type': 'application/pdf' },
    })
    expect(asPdf.statusCode).toBe(415)
    const signedOut = await context.send('POST', '/api/uploads/fotos', {
      payload: bundle,
      signedIn: false,
      headers: { 'content-type': 'application/x-tar' },
    })
    expect(signedOut.statusCode).toBe(401)
    const withoutToken = await context.send('POST', '/api/uploads/fotos', {
      payload: bundle,
      csrf: false,
      headers: { 'content-type': 'application/x-tar' },
    })
    expect(withoutToken.statusCode).toBe(403)
    expect(entries(context.config.scanDir)).toEqual([])
  })

  it('stops reading a bundle as soon as it passes the size limit', async () => {
    const { config } = await start()
    const bundle = photoBundle([{ bytes: first }, { bytes: second }])
    await expect(
      receiveUpload(
        Readable.from([bundle]),
        config.scanDir,
        'fotos',
        bundle.length - 1,
        [],
        'photos',
      ),
    ).rejects.toMatchObject({ code: 'TOO_LARGE' })
    expect(entries(config.scanDir)).toEqual([])
  })
})

/** A bundle whose only page is named .jpg but is a PNG. */
function photoBundleWithWrongFormat() {
  const bundle = photoBundle([{ bytes: fakePng(1000, 1400, 'PNG') }])
  // Rename "seite-001-d000.png" to ".jpg" and fix the header checksum.
  bundle.write('jpg', 15, 'latin1')
  bundle.fill(0x20, 148, 156)
  let sum = 0
  for (let index = 0; index < 512; index += 1) sum += bundle[index]!
  bundle.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
  return bundle
}

describe('uploads into "Altbestand" (#15)', () => {
  const legacyConfig = () => loadConfig(tempEnvironment({ legacy: true }))
  const pdf = textPdf(['Erfundene alte Rechnung'])
  const sendPdf = (context: Awaited<ReturnType<typeof start>>, query: string) =>
    context.send('POST', `/api/uploads${query}`, {
      payload: pdf,
      headers: {
        'content-type': 'application/pdf',
        'x-file-name': 'alt.pdf',
      },
    })
  const folders = (config: ReturnType<typeof loadConfig>) =>
    [config.scanDir, config.scanPrivateDir, config.scanLegacyDir!].map(entries)

  it('puts a PDF and photos into the "Altbestand" folder', async () => {
    const context = await start(legacyConfig())
    const response = await sendPdf(context, '?altbestand=1')
    expect(response.statusCode).toBe(202)
    const { fileName, source, legacy } = response.json<{
      fileName: string
      source: string
      legacy: boolean
    }>()
    expect([source, legacy]).toEqual(['scan', true])
    expect(fileName).toMatch(/^alt-[0-9a-f]{8}\.pdf$/u)
    expect(folders(context.config)).toEqual([[], [], [fileName]])

    const bundle = photoBundle([{ bytes: first }])
    const photos = await context.upload(bundle, '?altbestand=1')
    expect(photos.statusCode).toBe(202)
    expect(photos.json<{ legacy: boolean }>().legacy).toBe(true)
    const [, , legacyFiles] = folders(context.config)
    expect(legacyFiles).toHaveLength(2)
    expect(entries(context.config.scanDir)).toEqual([])
    expect(entries(context.config.scanPrivateDir)).toEqual([])
  })

  it('says so when no "Altbestand" folder is set up, and writes nothing', async () => {
    const context = await start()
    const response = await sendPdf(context, '?altbestand=1')
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      code: 'legacy-folder-missing',
      message:
        'Für den Altbestand ist kein Eingangsordner eingerichtet. Lade den Brief normal hoch und lege ihn danach auf seiner Seite in den Altbestand.',
    })
    const photos = await context.upload(
      photoBundle([{ bytes: first }]),
      '?altbestand=1',
    )
    expect(photos.statusCode).toBe(409)
    expect(entries(context.config.scanDir)).toEqual([])
    expect(entries(context.config.scanPrivateDir)).toEqual([])
  })

  it('refuses unclear or contradicting flags', async () => {
    const context = await start(legacyConfig())
    for (const query of [
      '?altbestand=ja',
      '?altbestand=true',
      '?altbestand=0',
      '?altbestand=1&altbestand=1',
      '?altbestand=1&privat=1',
      '?privat=1&altbestand=1',
    ]) {
      expect((await sendPdf(context, query)).statusCode, query).toBe(400)
      expect(
        (await context.upload(photoBundle([{ bytes: first }]), query))
          .statusCode,
        query,
      ).toBe(400)
    }
    expect(folders(context.config)).toEqual([[], [], []])
  })

  it('never writes an upload for "Altbestand" into a folder that is also "privat"', async () => {
    // Not reachable through the configuration, which keeps the folders
    // apart; the upload checks it again without relying on that.
    const config = legacyConfig()
    const context = await start({
      ...config,
      scanLegacyDir: config.scanPrivateDir,
    })
    expect((await sendPdf(context, '?altbestand=1')).statusCode).toBe(503)
    expect(entries(config.scanPrivateDir)).toEqual([])
  })

  it('never writes a private upload into the "Altbestand" folder behind a link', async () => {
    const context = await start(legacyConfig())
    const { scanPrivateDir, scanLegacyDir } = context.config
    rmSync(scanPrivateDir, { recursive: true })
    symlinkSync(scanLegacyDir!, scanPrivateDir)
    expect((await sendPdf(context, '?privat=1')).statusCode).toBe(503)
    expect(entries(scanLegacyDir!)).toEqual([])
  })
})
