import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { ablageAccounts } from '../seed/ablage.mjs'
import { expect } from '../support/fixtures'
import { expectNoHorizontalOverflow } from '../support/session'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(
  ablageAccounts,
  'Kein Ablage-Testkonto für diese Ansicht.',
)

test.describe.configure({ mode: 'default' })

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url))

/**
 * The invented photos, made different per view and attempt (bytes after the
 * end of an image do not change it), so the views never share one letter.
 */
function photos(tag: string) {
  const unique = (bytes: Buffer) => Buffer.concat([bytes, Buffer.from(tag)])
  return {
    first: {
      name: 'IMG_0001.jpg',
      mimeType: 'image/jpeg',
      buffer: unique(fixture('erfundenes-foto-seite-1.jpg')),
    },
    second: {
      name: 'IMG_0002.png',
      mimeType: 'image/png',
      buffer: unique(fixture('erfundenes-foto-seite-2.png')),
    },
    third: {
      name: 'IMG_0003.jpg',
      mimeType: 'image/jpeg',
      buffer: unique(fixture('erfundenes-foto-seite-3.jpg')),
    },
  }
}

/** Names of the pages inside a bundle as the server receives it. */
function bundlePages(bundle: Buffer) {
  const names: string[] = []
  for (let offset = 0; offset + 512 <= bundle.length;) {
    const header = bundle.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    names.push(
      header.subarray(0, 100).toString('latin1').replace(/\0.*$/su, ''),
    )
    const size = parseInt(header.subarray(124, 135).toString('latin1'), 8)
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return names
}

function photoDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Fotos als Brief hochladen' })
}

function letters(page: Page) {
  return page.getByRole('region', { name: 'Briefe' }).getByRole('listitem')
}

test('Drei Fotos werden in der gewählten Reihenfolge ein Brief', async ({
  page,
}, testInfo) => {
  // The scanner waits until a file has stayed unchanged for ten seconds.
  test.setTimeout(90_000)
  const { first, second, third } = photos(
    `${testInfo.project.name}-${testInfo.retry}-drei`,
  )
  await page.goto('/ablage')
  await page.getByRole('button', { name: 'Fotos hochladen' }).click()
  const dialog = photoDialog(page)
  // No real camera: the file choice is filled in, as the phone would.
  await dialog.getByLabel('Fotos auswählen').setInputFiles([first, second])
  await dialog.getByLabel('Fotos auswählen').setInputFiles([third])
  const pages = dialog
    .getByRole('list', { name: 'Seiten' })
    .getByRole('listitem')
  await expect(pages).toHaveCount(3)
  await expect(dialog.getByRole('img', { name: 'Seite 3' })).toBeVisible()
  await expectNoHorizontalOverflow(page)

  // The third photo becomes page 2, the first one is turned once.
  await dialog.getByRole('button', { name: 'Seite 3 nach oben' }).click()
  await dialog.getByRole('button', { name: 'Seite 1 drehen' }).click()
  await expect(pages.first()).toContainText('gedreht um 90°')

  const sent = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/uploads/fotos',
  )
  await dialog
    .getByRole('button', { name: 'Als Brief mit 3 Seiten hochladen' })
    .click()
  const request = await sent
  expect(new URL(request.url()).search).toBe('')
  const bundle = request.postDataBuffer()!
  expect(bundlePages(bundle)).toEqual([
    'seite-001-d090.jpg',
    'seite-002-d000.jpg',
    'seite-003-d000.png',
  ])
  // The photos go out unchanged.
  expect(
    bundle.subarray(512, 512 + first.buffer.length).equals(first.buffer),
  ).toBe(true)

  await expect(
    page
      .getByRole('status')
      .and(
        page.getByText(
          'Die 3 Fotos wurden als ein Brief hochgeladen und erscheinen in Kürze in der Ablage.',
          { exact: true },
        ),
      ),
  ).toBeVisible()
  await expect(dialog).toBeHidden()
  const { fileName } = (await (await request.response())!.json()) as {
    fileName: string
  }
  expect(fileName).toMatch(/^Fotos \d{2}\.\d{2}\.\d{4}-[0-9a-f]{8}\.tar$/u)
  const suffix = /-([0-9a-f]{8})\.tar$/u.exec(fileName)![1]!

  await page.getByLabel('Suche im Brieftext').fill(suffix)
  await expect(async () => {
    await page.reload()
    await expect(
      letters(page).getByRole('link', { name: fileName }),
    ).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 60_000, intervals: [2000] })
})

test('Fotos lassen sich als privat hochladen und einzeln entfernen', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000)
  const { first, second } = photos(
    `${testInfo.project.name}-${testInfo.retry}-privat`,
  )
  await page.goto('/ablage')
  await page.getByRole('button', { name: 'Fotos hochladen' }).click()
  const dialog = photoDialog(page)
  // The narrowest phones: every page action stays on screen.
  if (testInfo.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 740 })
  await dialog.getByLabel('Fotos auswählen').setInputFiles([first, second])
  for (const action of ['nach oben', 'nach unten', 'drehen', 'entfernen'])
    await expect(
      dialog.getByRole('button', { name: `Seite 2 ${action}` }),
    ).toBeInViewport({ ratio: 1 })
  await dialog.getByRole('button', { name: 'Seite 1 entfernen' }).click()
  await expect(
    dialog.getByRole('list', { name: 'Seiten' }).getByRole('listitem'),
  ).toHaveCount(1)
  await dialog.getByRole('radio', { name: /^Privat/u }).check()

  const sent = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/uploads/fotos',
  )
  await dialog
    .getByRole('button', { name: 'Als Brief mit 1 Seite hochladen' })
    .click()
  const request = await sent
  expect(new URL(request.url()).search).toBe('?privat=1')
  expect(bundlePages(request.postDataBuffer()!)).toEqual(['seite-001-d000.png'])
  await expect(
    page
      .getByRole('status')
      .and(
        page.getByText(
          'Das Foto wurde als Brief hochgeladen und erscheint in Kürze in der Ablage.',
          { exact: true },
        ),
      ),
  ).toBeVisible()
  const { fileName, source } = (await (await request.response())!.json()) as {
    fileName: string
    source: string
  }
  expect(source).toBe('privat')
  const suffix = /-([0-9a-f]{8})\.tar$/u.exec(fileName)![1]!
  await page.getByLabel('Suche im Brieftext').fill(suffix)
  await expect(async () => {
    await page.reload()
    const row = letters(page).filter({
      has: page.getByRole('link', { name: fileName }),
    })
    await expect(row.getByText('Privat', { exact: true })).toBeVisible({
      timeout: 2000,
    })
  }).toPass({ timeout: 60_000, intervals: [2000] })
})

test('Eine als Foto getarnte Datei wird mit verständlicher Meldung abgelehnt', async ({
  page,
}) => {
  await page.goto('/ablage')
  await page.getByRole('button', { name: 'Fotos hochladen' }).click()
  const dialog = photoDialog(page)
  await dialog.getByLabel('Fotos auswählen').setInputFiles([
    {
      name: 'urlaub.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('%PDF-1.4\nKein Foto, nur erfunden\n%%EOF\n'),
    },
    {
      name: 'IMG_0004.HEIC',
      mimeType: 'image/heic',
      buffer: Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from('ftypheic\0\0\0\0mif1heic'),
      ]),
    },
  ])
  await expect(dialog.getByRole('alert')).toHaveText(
    'Nicht übernommen: urlaub.jpg: Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.; IMG_0004.HEIC: HEIC-Fotos kann PostFuchs noch nicht lesen. Stell die Kamera am Handy auf JPEG um („Kompatibel“ statt „Hohe Effizienz“) oder wähle ein anderes Foto.',
  )
  await expect(dialog.getByRole('list', { name: 'Seiten' })).toHaveCount(0)
  await expect(
    dialog.getByRole('button', { name: /hochladen$/u }),
  ).toBeDisabled()
  await expectNoHorizontalOverflow(page)
})

test('Hineingezogene Fotos öffnen den Dialog und kommen dort dazu', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name === 'mobile',
    'Ziehen gibt es am Handy nicht.',
  )
  const { first, second } = photos(`${testInfo.project.name}-ziehen`)
  // Files dropped as the browser delivers them when dragging from the desktop.
  async function drop(selector: string, file: typeof first) {
    const transfer = await page.evaluateHandle(
      ({ name, type, bytes }) => {
        const data = new DataTransfer()
        data.items.add(new File([new Uint8Array(bytes)], name, { type }))
        return data
      },
      { name: file.name, type: file.mimeType, bytes: [...file.buffer] },
    )
    await page.dispatchEvent(selector, 'dragover', { dataTransfer: transfer })
    await page.dispatchEvent(selector, 'drop', { dataTransfer: transfer })
  }

  const uploads: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/uploads'))
      uploads.push(request.url())
  })
  await page.goto('/ablage')
  // While the session loads, the first <main> is the loading notice, which
  // takes no drops; wait for the filing page itself.
  await expect(
    page.getByRole('heading', { name: 'Ablage', exact: true }),
  ).toBeVisible()
  await drop('main', first)
  const dialog = photoDialog(page)
  const pages = dialog
    .getByRole('list', { name: 'Seiten' })
    .getByRole('listitem')
  await expect(pages).toHaveCount(1)
  await drop('[role="dialog"]', second)
  await expect(pages).toHaveCount(2)
  await expect(dialog.getByRole('img', { name: 'Seite 2' })).toBeVisible()
  // Nothing was uploaded behind the dialog's back.
  expect(uploads).toEqual([])
})
