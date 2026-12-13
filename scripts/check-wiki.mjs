// Check the source pages offline. An optional site directory lets us review
// pending screenshots. Export only after every chapter has passed the checks.
import assert from 'node:assert/strict'
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  options: { export: { type: 'string' } },
  allowPositionals: true,
})
assert(
  positionals.length <= 1,
  'Gib höchstens einen Ordner für die Website an.',
)
const root = fileURLToPath(new URL('../', import.meta.url))
const site = positionals[0] ?? join(root, 'site')
const directory = join(root, 'docs/wiki')
const repo = 'https://github.com/FrankMudhenn/postfuchs'
const source = `${repo}/blob/main/`
const raw = 'https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/'
const linkPattern = /(!?)\[([^\]\n]*)\]\(([^)\n]*)\)/gu
const pages = new Map(
  readdirSync(directory)
    .filter((file) => file.endsWith('.md'))
    .map((file) => [file, readFileSync(join(directory, file), 'utf8')]),
)

// The table of contents pairs the German and English versions of each chapter.
assert(pages.has('Home.md'), 'Die Wiki-Startseite fehlt.')
const chapters = new Map()
for (const row of pages.get('Home.md').split('\n')) {
  if (!row.trimStart().startsWith('|') || !row.includes('](')) continue
  const targets = [...row.matchAll(linkPattern)].map((match) => match[3])
  assert.equal(
    targets.length,
    2,
    `Unvollständige Kapitelzeile in Home → ${row}`,
  )
  const [de, en] = targets
  assert(
    de !== en && !chapters.has(de) && !chapters.has(en),
    `Doppelter Eintrag in Home → ${row}`,
  )
  chapters.set(de, {
    language: 'de',
    other: en,
    switchLabel: 'English',
    folder: 'site/bilder/fotos/',
  })
  chapters.set(en, {
    language: 'en',
    other: de,
    switchLabel: 'Deutsch',
    folder: 'site/en/bilder/fotos/',
  })
}
assert(chapters.size, 'Keine Kapitel in Home gefunden')
assert.deepEqual(
  new Set(pages.keys()),
  new Set(['Home.md', '_Sidebar.md', ...chapters.keys()]),
  'Die Kapitel in Home und die Wiki-Dateien stimmen nicht überein.',
)

function checkSourceLink(address, name) {
  if (!address.href.startsWith(source) || !address.pathname.endsWith('.md'))
    return
  const path = decodeURI(address.href.slice(source.length).split(/[?#]/u)[0])
  checkSection(readFileSync(join(root, path), 'utf8'), address, name)
}

function checkSection(doc, address, name) {
  const anchor = decodeURIComponent(address.hash.slice(1))
  if (anchor) {
    const headings = [...doc.matchAll(/^#+ (.+)$/gmu)].map(([, heading]) =>
      heading.toLowerCase().replace(/[.:]/gu, '').replaceAll(' ', '-'),
    )
    assert(headings.includes(anchor), `Abschnitt fehlt in ${name} → ${address}`)
  }
}

// GitHub renders README.md on the project page. Both language versions link
// straight to the published chapters, including individual setup steps.
for (const [name, language, alternate] of [
  ['README.md', 'de', 'README.en.md'],
  ['README.en.md', 'en', 'README.md'],
]) {
  const readme = readFileSync(join(root, name), 'utf8')
  let hasSwitch = false
  let hasGuide = false
  for (const [, image, , url] of readme.matchAll(linkPattern)) {
    if (image) continue
    if (url === alternate) hasSwitch = true
    const address = new URL(url, source)
    assert(
      !address.href.startsWith(`${source}docs/`),
      `Bitte in ${name} direkt ins Wiki verlinken → ${url}`,
    )
    if (!address.href.startsWith(`${repo}/wiki/`)) continue
    hasGuide = true
    const page = decodeURIComponent(address.pathname.split('/').at(-1)) + '.md'
    assert(chapters.has(page), `Unbekanntes Wiki-Kapitel in ${name} → ${url}`)
    assert.equal(
      chapters.get(page).language,
      language,
      `Falsche Sprache in ${name} → ${url}`,
    )
    checkSection(pages.get(page), address, name)
  }
  assert(hasSwitch, `Sprachwechsel fehlt in ${name}`)
  assert(hasGuide, `Handbuch fehlt in ${name}`)
}

// Resolve local image paths against the source page, including for the export.
// Only images from the website's screenshot folders imply a UI language.
function projectImage(url, name, chapter) {
  const image = new URL(url, raw + 'docs/wiki/')
  assert(image.href.startsWith(raw), `Falsche Bildquelle in ${name}`)
  const path = decodeURI(image.href.slice(raw.length).split(/[?#]/u)[0])
  assert.match(path, /\.(?:png|jpe?g|webp|gif|svg|avif)$/iu)
  if (chapter && /^site\/(?:en\/)?bilder\/fotos\//u.test(path)) {
    assert(
      path.startsWith(chapter.folder),
      `Falsche Bildsprache in ${name} → ${path}`,
    )
  }
  const file = path.startsWith('site/')
    ? join(site, path.slice(5))
    : join(root, path)
  const info = statSync(file)
  assert(
    info.isFile() && info.size > 0,
    `Leeres oder fehlendes Bild in ${name} → ${path}`,
  )
  if (path.endsWith('.webp')) {
    const bytes = readFileSync(file)
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', path)
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', path)
  }
  return image.href
}

const sidebar = new Set()
const wikiPages = new Map()
let linkCount = 0
let imageCount = 0
for (const [name, page] of pages) {
  const chapter = chapters.get(name)
  const urls = new Map()
  const content = page.replace(linkPattern, (match, image, label, url) => {
    assert(label.trim(), `Leerer Link- oder Alternativtext in ${name}`)
    if (image) {
      imageCount++
      const address = projectImage(url, name, chapter)
      return url.startsWith('https://') ? match : `![${label}](${address})`
    }
    linkCount++
    if (url.startsWith('https://')) {
      checkSourceLink(new URL(url), name)
      return match
    }
    assert(pages.has(url), `Unbekannte Wikiseite in ${name} → ${url}`)
    urls.set(label, url)
    if (name === '_Sidebar.md') sidebar.add(url)
    return `[${label}](${repo}/wiki/${encodeURIComponent(url.slice(0, -3))})`
  })
  if (chapter) {
    assert.equal(
      urls.get(chapter.switchLabel),
      chapter.other,
      `Sprachwechsel fehlt in ${name}`,
    )
    assert(
      [...urls.values()].includes('Home.md'),
      `Link zur Startseite fehlt in ${name}`,
    )
  }
  wikiPages.set(name, content)
}
for (const name of chapters.keys()) {
  assert(sidebar.has(name), `Link fehlt von _Sidebar nach ${name}`)
}
console.log(
  `${pages.size} Wiki-Dateien, ${linkCount} Links und ${imageCount} Bilder geprüft.`,
)

if (values.export !== undefined) {
  // A fresh directory avoids overwriting existing pages or mixing old exports.
  mkdirSync(values.export)
  for (const [name, content] of wikiPages) {
    writeFileSync(join(values.export, name), content, { flag: 'wx' })
  }
  console.log(
    `Wiki-Dateien für die Veröffentlichung in ${values.export} abgelegt.`,
  )
}
