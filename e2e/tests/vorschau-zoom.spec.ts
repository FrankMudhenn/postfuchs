import type { Locator } from '@playwright/test'
import { manualPaymentSender } from '../seed/zahlung-von-hand.mjs'
import { zahlungAccounts } from '../seed/zahlungen.mjs'
import { expect, test } from '../support/fixtures'
import { filterFilingBySender } from '../support/filing'
import { signIn } from '../support/session'

test.beforeEach(async ({ page }, { project, retry }) => {
  const account = zahlungAccounts[project.name]
  if (!account) throw new Error('Kein Zahlungs-Testkonto für diese Ansicht.')
  await signIn(page, account)
  const sender = manualPaymentSender('Korrigieren', project.name, retry)
  await page.goto('/ablage')
  await filterFilingBySender(page, sender)
  await page
    .getByRole('region', { name: 'Briefe' })
    .getByRole('link', { name: sender, exact: true })
    .click()
  await page
    .getByRole('region', { name: 'Zahlungen', exact: true })
    .getByRole('link', { name: 'Korrigieren' })
    .click()
})

async function waitForImage(image: Locator, minWidth = 0) {
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.naturalWidth),
    )
    .toBeGreaterThan(minWidth)
}

async function visiblePoint(frame: Locator, pane: Locator) {
  const [box, viewport] = await Promise.all([
    frame.boundingBox(),
    pane.boundingBox(),
  ])
  if (!box || !viewport)
    throw new Error('Die Seitenvorschau ist nicht sichtbar.')
  return {
    x:
      (Math.max(box.x, viewport.x) +
        Math.min(box.x + box.width, viewport.x + viewport.width)) /
      2,
    y:
      (Math.max(box.y, viewport.y) +
        Math.min(box.y + box.height, viewport.y + viewport.height)) /
      2,
  }
}

test('Vergrößert die Seite scharf, verschiebt sie und schließt mit Escape', async ({
  page,
}, { project }) => {
  test.skip(project.name === 'mobile', 'Hier wird die Maus am Rechner geprüft.')
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  const pane = dialog.getByRole('region', { name: 'Briefvorschau' })
  const frame = pane.getByRole('group', { name: /^Zoom Seite 1,/u })
  const image = frame.getByRole('img', { name: 'Seite 1', exact: true })
  await waitForImage(image)
  const zoom = pane.getByRole('group', { name: 'Zoom', exact: true })
  const enlarge = zoom.getByRole('button', { name: 'Vergrößern' })
  await enlarge.click()
  await enlarge.click()
  await expect(zoom.getByText('200 %', { exact: true })).toBeVisible()
  await expect(image).toHaveAttribute('src', /\/pages\/1\/large$/u)
  await waitForImage(image, 1000)
  const before = await image.boundingBox()
  const clip = await frame.boundingBox()
  if (!before || !clip) throw new Error('Seite und Rahmen brauchen eine Größe.')
  expect(before.width).toBeGreaterThan(clip.width)
  const point = await visiblePoint(frame, pane)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 60, point.y, { steps: 5 })
  await page.mouse.up()
  await expect
    .poll(
      async () => (await image.boundingBox())?.x ?? Number.NEGATIVE_INFINITY,
    )
    .toBeGreaterThan(before.x + 20)

  await page.keyboard.down('Control')
  try {
    await page.mouse.wheel(0, -100)
  } finally {
    await page.keyboard.up('Control')
  }
  await expect(zoom.getByText('250 %', { exact: true })).toBeVisible()
  await frame.focus()
  await expect(frame).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('Scrollt, zoomt und verschiebt die Seite am Handy', async ({
  page,
  browserName,
}, { project }) => {
  test.skip(
    project.name !== 'mobile',
    'Hier wird die Bedienung am Handy geprüft.',
  )
  test.skip(
    browserName !== 'chromium',
    'Die Touch-Gesten per CDP brauchen Chromium.',
  )
  await page.setViewportSize({ width: 412, height: 590 })
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  await dialog.getByRole('button', { name: 'Brief', exact: true }).click()
  const pane = dialog.getByRole('region', { name: 'Briefvorschau' })
  const frame = pane.getByRole('group', { name: /^Zoom Seite 1,/u })
  const image = frame.getByRole('img', { name: 'Seite 1', exact: true })
  const zoom = pane.getByRole('group', { name: 'Zoom', exact: true })
  const bottomZoom = pane.getByRole('group', {
    name: 'Zoom unten',
    exact: true,
  })
  await waitForImage(image)
  await expect(frame).toHaveCSS('touch-action', 'pan-y')
  await expect(zoom.getByText('100 %', { exact: true })).toBeVisible()
  const before = await dialog.evaluate((element) => element.scrollTop)
  const point = await visiblePoint(frame, dialog)
  await page.mouse.move(point.x, point.y)
  await page.mouse.wheel(0, 130)
  await expect
    .poll(() => dialog.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before)
  const tap = await visiblePoint(frame, dialog)
  await page.touchscreen.tap(tap.x, tap.y)
  await page.touchscreen.tap(tap.x, tap.y)
  await expect(frame).toHaveAccessibleName('Zoom Seite 1, 200 %')
  await expect(frame).toHaveCSS('touch-action', 'none')
  await bottomZoom.getByRole('button', { name: 'Originalgröße' }).click()
  await expect(bottomZoom).toBeHidden()
  await expect(frame).toHaveAccessibleName('Zoom Seite 1, 100 %')
  await expect(frame).toHaveCSS('touch-action', 'pan-y')
  await frame.scrollIntoViewIfNeeded()

  const cdp = await page.context().newCDPSession(page)
  try {
    const { x, y } = await visiblePoint(frame, dialog)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: x - 20, y, id: 1 },
        { x: x + 20, y, id: 2 },
      ],
    })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: x - 40, y, id: 1 },
        { x: x + 40, y, id: 2 },
      ],
    })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await expect(zoom.getByText('200 %', { exact: true })).toBeVisible()
    await expect(frame).toHaveCSS('touch-action', 'none')

    const position = await image.boundingBox()
    if (!position) throw new Error('Das gezoomte Bild ist nicht sichtbar.')
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 1 }],
    })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + 60, y, id: 1 }],
    })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await expect
      .poll(
        async () => (await image.boundingBox())?.x ?? Number.NEGATIVE_INFINITY,
      )
      .toBeGreaterThan(position.x + 20)
  } finally {
    await cdp.detach()
  }
})

test('Zeigt markierbaren Text und kopiert ihn in Chromium', async ({
  page,
  context,
}, { project }) => {
  const dialog = page.getByRole('dialog', { name: 'Zahlung korrigieren' })
  if (project.name === 'mobile')
    await dialog.getByRole('button', { name: 'Brief', exact: true }).click()
  const pane = dialog.getByRole('region', { name: 'Briefvorschau' })
  const text = pane.getByRole('button', { name: 'Text', exact: true })
  await text.click()
  await expect(text).toHaveAttribute('aria-pressed', 'true')
  await expect(text).toBeFocused()
  await expect(
    pane.getByRole('heading', { name: 'Seite 1', exact: true }),
  ).toBeVisible()
  const textPage = pane.getByText(
    'Erfundene Briefvorschau Bitte überweise an DE89 3704 0044 0532 0130 00',
    { exact: true },
  )
  await expect(textPage).toBeVisible()
  await textPage.scrollIntoViewIfNeeded()
  const [start, end] = await textPage.evaluate((element) => {
    const content = element.firstChild!
    const sentenceStart = content.textContent!.indexOf('Bitte überweise')
    const range = document.createRange()
    range.setStart(content, sentenceStart)
    range.setEnd(content, content.textContent!.length)
    const lines = range.getClientRects()
    const first = lines[0]!
    const last = lines[lines.length - 1]!
    return [
      { x: first.left, y: (first.top + first.bottom) / 2 },
      { x: last.right, y: (last.top + last.bottom) / 2 },
    ] as const
  })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 5 })
  await page.mouse.up()
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toContain('DE89 3704 0044 0532 0130 00')

  if (project.name === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await pane
      .getByRole('button', { name: 'Text von Seite 1 kopieren' })
      .click()
    await expect(
      pane.getByRole('button', { name: 'Kopiert', exact: true }),
    ).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'Erfundene Briefvorschau\nBitte überweise an DE89 3704 0044 0532 0130 00',
    )
  }
})
