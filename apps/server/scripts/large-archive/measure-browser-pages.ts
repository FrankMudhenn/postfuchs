import { setTimeout as delay } from 'node:timers/promises'
import {
  expect,
  type CDPSession,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test'
import { ArchiveError } from './run.js'

type Ready = (page: Page) => Locator
const filing = '/ablage?ordner=alle'

const detailReady: Ready = (page) =>
  page.getByRole('main').getByRole('heading', { level: 1 })
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true })

function filingRows(page: Page) {
  return region(page, 'Briefe')
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Zuordnen:/u }) })
}

const filingReady: Ready = (page) =>
  filingRows(page)
    .first()
    .or(region(page, 'Briefe').getByText(/^(?:\d{4} · )?0 Briefe$/u))

const tasksReady: Ready = (page) =>
  region(page, 'Zahlungen')
    .getByRole('listitem')
    .first()
    .or(page.getByText(/^Nichts zu bezahlen/u))

const searchFiling = (q: string) => `/ablage?${new URLSearchParams({ q })}`

export type Targets = {
  folder?: { id: number; year: string }
  sender?: number
  document?: number
  payment?: number
}

export const letterPath = (id: number) => `/ablage/${id}`

function pageScenarios({ folder, sender, document, payment }: Targets) {
  const cases: { name: string; path?: string; ready: Ready }[] = [
    {
      name: 'Zu erledigen',
      path: '/',
      ready: tasksReady,
    },
    { name: 'Ablage', path: filing, ready: filingReady },
    {
      name: 'Ablage mit Rechnung',
      path: searchFiling('Rechnung'),
      ready: filingReady,
    },
    {
      name: 'Ablage mit Jahresabrechnung Strom',
      path: searchFiling('Jahresabrechnung Strom'),
      ready: filingReady,
    },
    {
      name: 'Ablage mit größtem Ordner und Jahr',
      path: folder && `/ablage?ordner=${folder.id}&jahr=${folder.year}`,
      ready: filingReady,
    },
    {
      name: 'Absender-Liste',
      path: '/absender',
      ready: (page) =>
        page
          .getByRole('main')
          .getByRole('listitem')
          .first()
          .or(page.getByText(/^Noch keine Absender\./u)),
    },
    {
      name: 'Absender mit den meisten Briefen',
      path: sender === undefined ? undefined : `/absender/${sender}`,
      ready: detailReady,
    },
    {
      name: 'Verträge',
      path: '/vertraege',
      ready: (page) =>
        page
          .getByRole('main')
          .getByRole('listitem')
          .first()
          .or(page.getByText(/^Noch keine Verträge\./u)),
    },
    {
      name: 'Brief aus langem Vorgang',
      path: document === undefined ? undefined : letterPath(document),
      ready: detailReady,
    },
    {
      name: 'Zahlung',
      path: payment === undefined ? undefined : `/zu-erledigen/${payment}`,
      ready: detailReady,
    },
    {
      name: 'Papierkorb',
      path: '/papierkorb',
      ready: (page) =>
        page
          .getByRole('list', { name: 'Briefe im Papierkorb' })
          .getByRole('listitem')
          .first()
          .or(page.getByText(/^Der Papierkorb ist leer\./u)),
    },
  ]
  return cases
}

async function visit(page: Page, path: string, ready: Ready) {
  const response = await page.goto(path, { waitUntil: 'domcontentloaded' })
  if (!response?.ok())
    throw new ArchiveError(
      `Die Seite antwortete mit HTTP ${response?.status() ?? 'unbekannt'}.`,
    )
  await ready(page).first().waitFor({ state: 'visible' })
}

function trackApi(page: Page) {
  const api = (url: string) => new URL(url).pathname.startsWith('/api/')
  const requests = new Set<Request>()
  const totals = {
    apiResponses: 0,
    apiBodyBytes: 0,
    apiBodiesUnavailable: 0,
    apiHttpErrors: 0,
    apiRequestFailures: 0,
  }
  let pendingBodies = 0
  let lastActivity = performance.now()

  const started = (request: Request) => {
    if (!api(request.url())) return
    requests.add(request)
    lastActivity = performance.now()
  }
  const finished = (request: Request) => {
    if (requests.delete(request)) lastActivity = performance.now()
  }
  const failed = (request: Request) => {
    if (requests.has(request)) totals.apiRequestFailures++
    finished(request)
  }
  const responded = (response: Response) => {
    if (!requests.has(response.request())) return
    totals.apiResponses++
    if (response.status() >= 400) totals.apiHttpErrors++
    if (response.status() === 204 || response.status() === 304) return
    pendingBodies++
    void response
      .body()
      .then(
        (body) => {
          totals.apiBodyBytes += body.length
        },
        () => {
          totals.apiBodiesUnavailable++
        },
      )
      .finally(() => {
        pendingBodies--
      })
  }
  page.on('request', started)
  page.on('requestfinished', finished)
  page.on('requestfailed', failed)
  page.on('response', responded)
  return {
    async settle() {
      const deadline = performance.now() + 15_000
      while (
        requests.size ||
        pendingBodies ||
        performance.now() - lastActivity < 500
      ) {
        if (page.isClosed() || performance.now() > deadline)
          throw new ArchiveError(
            'Die API-Antworten der Seite wurden nicht vollständig empfangen.',
          )
        await delay(50)
      }
      return { ...totals }
    },
    stop() {
      page.off('request', started)
      page.off('requestfinished', finished)
      page.off('requestfailed', failed)
      page.off('response', responded)
    },
  }
}

async function footprint(page: Page, cdp: CDPSession) {
  const domNodes = await page.evaluate(() => {
    const walker = globalThis.document.createTreeWalker(globalThis.document)
    let count = 1
    while (walker.nextNode()) count++
    return count
  })
  const { metrics } = await cdp.send('Performance.getMetrics')
  const jsHeapUsedBytes = metrics.find(
    ({ name }) => name === 'JSHeapUsedSize',
  )?.value
  if (jsHeapUsedBytes === undefined)
    throw new ArchiveError(
      'Chromium meldet die Größe des JavaScript-Heaps nicht.',
    )
  return { domNodes, jsHeapUsedBytes }
}

function median(values: number[]) {
  // All page metrics have exactly three samples.
  return [...values].sort((a, b) => a - b)[1]!
}

async function pageSample(
  page: Page,
  cdp: CDPSession,
  path: string,
  ready: Ready,
) {
  const api = trackApi(page)
  try {
    const started = performance.now()
    await visit(page, path, ready)
    const readyMs = performance.now() - started
    return { readyMs, ...(await api.settle()), ...(await footprint(page, cdp)) }
  } finally {
    api.stop()
  }
}

export async function measurePages(
  page: Page,
  cdp: CDPSession,
  targets: Targets,
) {
  const results = []
  for (const { name, path, ready } of pageScenarios(targets)) {
    if (path === undefined) {
      results.push({ name, unavailable: 'Kein passender Eintrag im Bestand.' })
      continue
    }
    try {
      await pageSample(page, cdp, path, ready)
      const samples: Awaited<ReturnType<typeof pageSample>>[] = []
      for (let run = 0; run < 3; run++)
        samples.push(await pageSample(page, cdp, path, ready))
      const first = samples[0]!
      const medians = Object.fromEntries(
        (Object.keys(first) as (keyof typeof first)[]).map((key) => [
          key,
          median(samples.map((sample) => sample[key])),
        ]),
      )
      results.push({ name, samples, medians })
    } catch (error) {
      const reason =
        error instanceof ArchiveError
          ? error.message
          : 'Die Seite erreichte den erwarteten Zustand nicht.'
      throw new ArchiveError(`${name}: ${reason}`)
    }
  }
  return results
}

async function wheelThroughList(page: Page, lastRow: Locator) {
  const bottom = await lastRow.evaluate((element) =>
    Math.max(
      0,
      Math.ceil(
        element.getBoundingClientRect().bottom +
          globalThis.scrollY -
          globalThis.innerHeight,
      ),
    ),
  )
  await page.evaluate(() =>
    globalThis.scrollTo({ top: 0, behavior: 'instant' }),
  )
  const viewport = page.viewportSize()!
  await page.mouse.move(viewport.width / 2, viewport.height / 2)
  const frames = await page.evaluateHandle(() => {
    const timestamps: number[] = []
    let id: number
    const tick = (time: number) => {
      timestamps.push(time)
      id = globalThis.requestAnimationFrame(tick)
    }
    id = globalThis.requestAnimationFrame(tick)
    return () => {
      globalThis.cancelAnimationFrame(id)
      return timestamps
    }
  })
  try {
    const started = performance.now()
    let previous = 0
    for (let step = 1; step <= 20; step++) {
      const target = Math.round((bottom * step) / 20)
      // Chromium supports wheel input in a touch-enabled context as well.
      await page.mouse.wheel(0, target - previous)
      await page.waitForFunction(
        (y) => Math.abs(globalThis.scrollY - y) <= 2,
        target,
        { timeout: 5_000 },
      )
      await page.evaluate(
        () =>
          new Promise<number>((resolve) =>
            globalThis.requestAnimationFrame(resolve),
          ),
      )
      previous = target
    }
    const durationMs = performance.now() - started
    const timestamps = await frames.evaluate((stop) => stop())
    const gaps = timestamps
      .slice(1)
      .map((time, index) => time - timestamps[index]!)
    const spanMs = (timestamps.at(-1) ?? 0) - (timestamps[0] ?? 0)
    return {
      input: 'wheel',
      steps: 20,
      distancePx: bottom,
      durationMs,
      frames: timestamps.length,
      framesPerSecond: spanMs > 0 ? (1_000 * gaps.length) / spanMs : null,
      longestFrameGapMs: gaps.length ? Math.max(...gaps) : null,
    }
  } finally {
    await frames.evaluate((stop) => stop()).catch(() => undefined)
    await frames.dispose()
  }
}

export async function measureScrolling(page: Page, cdp: CDPSession) {
  await visit(page, filing, filingReady)
  const rows = filingRows(page)
  const letters = await rows.count()
  const scroll =
    letters && (await wheelThroughList(page, rows.nth(letters - 1)))
  const pager = page.getByRole('navigation', { name: 'Seiten oben' })
  const where = pager.getByText(/^Seite [\d.]+ von [\d.]+ · /u)
  const pageCount = async () =>
    Number(
      /von ([\d.]+)/u.exec(await where.innerText())![1]!.replaceAll('.', ''),
    )
  const turns = []
  if (await pager.isVisible()) {
    const last = await pageCount()
    const steps = [
      ...[2, 3]
        .filter((target) => target <= last)
        .map((target) => ({
          button: 'Weiter',
          target,
        })),
      // Already there after "Weiter" with three pages or fewer.
      ...(last > 3 ? [{ button: 'Letzte Seite', target: last }] : []),
    ]
    for (const { button, target } of steps) {
      await pager.evaluate((element) => element.scrollIntoView())
      const started = performance.now()
      await pager.getByRole('button', { name: button, exact: true }).click()
      // The bar shows the new number only once the new page has arrived.
      await pager
        .getByText(
          new RegExp(`^Seite ${target.toLocaleString('de-DE')} von `, 'u'),
        )
        .waitFor({ state: 'visible' })
      await expect(
        region(page, 'Briefe').locator('[aria-busy="true"]'),
      ).toHaveCount(0)
      turns.push({
        button,
        page: target,
        letters: await rows.count(),
        ms: performance.now() - started,
      })
    }
  }
  return {
    letters,
    turns,
    afterPaging: await footprint(page, cdp),
    scroll: scroll ? { ...scroll, lettersAfterScroll: letters } : null,
  }
}

const twoLetters = 'St'

async function openDialog(opener: Locator, dialog: Locator) {
  const started = performance.now()
  await opener.click()
  await dialog.waitFor({ state: 'visible' })
  return performance.now() - started
}

export async function measureChoices(page: Page, letterId: number | undefined) {
  await visit(page, filing, filingReady)
  const filters = page.getByRole('search')
  const toggle = filters.getByRole('button', { name: /^Filter(?: \(\d+\))?$/u })
  const sender = filters.getByRole('combobox', {
    name: 'Absender',
    exact: true,
  })
  const senderList = filters.getByRole('listbox', {
    name: 'Absender',
    exact: true,
  })
  const filtersClosed = (await toggle.getAttribute('aria-expanded')) === 'false'
  const started = performance.now()
  if (filtersClosed) await toggle.click()
  await sender.click()
  const senderReadyMs = performance.now() - started
  const senderChoices = senderList.getByRole('option')
  const initialSenderChoices = await senderChoices.count()
  const typed = performance.now()
  await sender.fill(twoLetters)
  await senderChoices
    .first()
    .or(
      filters.getByText('Keine passenden Absender gefunden.', { exact: true }),
    )
    .first()
    .waitFor({ state: 'visible' })
  const filingSender = {
    expandedAfterSearch:
      (await sender.getAttribute('aria-expanded')) === 'true',
    controlReadyMs: senderReadyMs,
    initialCount: initialSenderChoices,
    twoLettersMs: performance.now() - typed,
    twoLettersCount: await senderChoices.count(),
  }

  let letterCase
  let letterFolder
  if (letterId !== undefined) {
    await visit(page, letterPath(letterId), detailReady)
    const cases = page.getByRole('dialog', {
      name: 'Vorgang zuordnen',
      exact: true,
    })
    const caseOpenMs = await openDialog(
      region(page, 'Vorgang').getByRole('button', {
        name: 'Vorgang zuordnen …',
        exact: true,
      }),
      cases,
    )
    await cases
      .getByText('Vorgänge werden geladen …', { exact: true })
      .waitFor({ state: 'hidden' })
    const existing = cases.getByRole('region').getByRole('radio')
    await existing
      .first()
      .or(
        cases.getByText('Keine passenden Vorgänge gefunden.', { exact: true }),
      )
      .first()
      .waitFor({ state: 'visible' })
    const initialCaseCount = await existing.count()
    await cases
      .getByRole('searchbox', { name: 'Vorgang suchen' })
      .fill(twoLetters)
    letterCase = {
      openMs: caseOpenMs,
      initialCount: initialCaseCount,
      twoLettersCount: await existing.count(),
    }
    await page.keyboard.press('Escape')
    await cases.waitFor({ state: 'hidden' })

    const folders = page.getByRole('dialog', {
      name: 'In Ordner legen',
      exact: true,
    })
    const folderOpenMs = await openDialog(
      region(page, 'Ordner').getByRole('button', {
        name: /^In Ordner legen …/u,
      }),
      folders,
    )
    const folderOptions = folders
      .getByRole('group', { name: 'Ordner im Regal' })
      .getByRole('checkbox')
    await folderOptions
      .first()
      .or(
        folders.getByText('Im Regal stehen noch keine Ordner.', {
          exact: true,
        }),
      )
      .first()
      .waitFor({ state: 'visible' })
    const initialFolderCount = await folderOptions.count()
    const folderSearch = folders.getByRole('searchbox', {
      name: 'Ordner suchen',
    })
    letterFolder = {
      openMs: folderOpenMs,
      initialCount: initialFolderCount,
      twoLettersCount: undefined as number | undefined,
    }
    if (await folderSearch.isVisible()) {
      await folderSearch.fill(twoLetters)
      letterFolder.twoLettersCount = await folderOptions.count()
    }
    await page.keyboard.press('Escape')
    await folders.waitFor({ state: 'hidden' })
  }

  await visit(page, '/', tasksReady)
  const taskSender = page
    .getByRole('search', { name: 'Filter' })
    .getByRole('combobox', { name: 'Absender', exact: true })
  let taskSenderChoice
  if (await taskSender.isVisible()) {
    const initialCount = await taskSender.evaluate(
      (element) => (element as HTMLSelectElement).options.length,
    )
    const started = performance.now()
    await taskSender.click()
    taskSenderChoice = {
      nativeSelectClickMs: performance.now() - started,
      initialCount,
    }
    await page.keyboard.press('Escape')
  }
  return {
    filingSender,
    letterCase: letterCase ?? null,
    letterFolder: letterFolder ?? null,
    taskSender: taskSenderChoice ?? null,
  }
}
