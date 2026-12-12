// Check the source pages offline. An optional site directory lets us review
// pending screenshots. Export only after every chapter has passed the checks.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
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
const photos =
  'https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/site/'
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
    other: en,
    switchLabel: 'English',
    folder: 'bilder/fotos/',
  })
  chapters.set(en, {
    other: de,
    switchLabel: 'Deutsch',
    folder: 'en/bilder/fotos/',
  })
}
assert(chapters.size, 'Keine Kapitel in Home gefunden')
assert.deepEqual(
  new Set(pages.keys()),
  new Set(['Home.md', '_Sidebar.md', ...chapters.keys()]),
  'Die Kapitel in Home und die Wiki-Dateien stimmen nicht überein.',
)

function checkSourceLink(url, name) {
  const [path, anchor] = url.slice(source.length).split('#')
  assert.match(path, /^(?:docs\/)?[\w-]+(?:\.[\w-]+)*\.md$/u)
  const doc = readFileSync(join(root, path), 'utf8')
  if (anchor) {
    const headings = [...doc.matchAll(/^#+ (.+)$/gmu)].map(([, heading]) =>
      heading.toLowerCase().replace(/[.:]/gu, '').replaceAll(' ', '-'),
    )
    assert(headings.includes(anchor), `Abschnitt fehlt in ${name} → ${url}`)
  }
}

const links = new Map()
const images = new Map()
let linkCount = 0
let imageCount = 0
for (const [name, page] of pages) {
  const chapter = chapters.get(name)
  const targets = new Set()
  const pictures = new Set()
  links.set(name, targets)
  images.set(name, pictures)
  for (const [, image, label, url] of page.matchAll(linkPattern)) {
    assert(label.trim(), `Leerer Link- oder Alternativtext in ${name}`)
    if (image) {
      assert(url.startsWith(photos), `Falsche Bildquelle in ${name}`)
      const path = url.slice(photos.length)
      assert.match(path, /^(?:en\/)?bilder\/fotos\/[\w.-]+\.webp$/u)
      if (chapter) {
        assert(
          path.startsWith(chapter.folder),
          `Falsche Bildsprache in ${name} → ${path}`,
        )
        pictures.add(path.slice(chapter.folder.length))
      }
      const bytes = readFileSync(join(site, path))
      assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', path)
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', path)
      imageCount++
      continue
    }
    linkCount++
    if (url.startsWith(source)) checkSourceLink(url, name)
    else if (url !== repo + '/releases') {
      assert(pages.has(url), `Unbekannte Wikiseite in ${name} → ${url}`)
      targets.add(url)
    }
  }
  if (chapter) {
    assert(
      page.includes(`[${chapter.switchLabel}](${chapter.other})`),
      `Sprachwechsel fehlt in ${name}`,
    )
    assert(targets.has('Home.md'), `Link zur Startseite fehlt in ${name}`)
  }
}
for (const [name, { other }] of chapters) {
  assert(
    links.get('_Sidebar.md').has(name),
    `Link fehlt von _Sidebar nach ${name}`,
  )
  assert.deepEqual(
    images.get(name),
    images.get(other),
    `Unterschiedliche Bilder in ${name} und ${other}`,
  )
}
console.log(
  `${pages.size} Wiki-Dateien, ${linkCount} Links und ${imageCount} Bilder geprüft.`,
)

if (values.export !== undefined) {
  // A fresh directory avoids overwriting existing pages or mixing old exports.
  mkdirSync(values.export)
  for (const [name, page] of pages) {
    const content = page.replace(linkPattern, (match, image, label, url) =>
      !image && pages.has(url)
        ? `[${label}](${repo}/wiki/${encodeURIComponent(url.slice(0, -3))})`
        : match,
    )
    writeFileSync(join(values.export, name), content, { flag: 'wx' })
  }
  console.log(
    `Wiki-Dateien für die Veröffentlichung in ${values.export} abgelegt.`,
  )
}
