import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

const root = realpathSync(fileURLToPath(new URL('../site/', import.meta.url)))
const scheme = /^[a-z][a-z\d+.-]*:/iu

function staysInSite(path: string) {
  const fromRoot = relative(root, path)
  return (
    fromRoot !== '..' &&
    !fromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(fromRoot)
  )
}

function normalizedUrl(value: string) {
  return value.replace(/[\t\n\r]/gu, '').trim()
}

function expectLocalFile(value: string, from: string, source: string) {
  const url = normalizedUrl(value)
  const label = `${relative(root, from)} ${source} ${JSON.stringify(value)}`
  expect(scheme.test(url) || /^[\\/]/u.test(url), label).toBe(false)
  const path = fileURLToPath(new URL(url, pathToFileURL(from)))
  expect(staysInSite(path), label).toBe(true)
  expect(statSync(path, { throwIfNoEntry: false })?.isFile(), label).toBe(true)
  expect(staysInSite(realpathSync(path)), label).toBe(true)
}

function* srcsetUrls(srcset: string) {
  // A URL may contain a comma. Only trailing commas and commas after a
  // descriptor separate candidates.
  let rest = srcset
  for (let match; (match = /^[\s,]*(\S+)(.*)$/su.exec(rest));) {
    const [, url, tail] = match
    yield url.replace(/,+$/u, '')
    rest = url.endsWith(',') ? tail : tail.replace(/^[^,]*(?:,|$)/u, '')
  }
}

const cssEscape = String.raw`\\(?:[\da-f]{1,6}(?:\r\n|\s)?|[\s\S])`
const cssString = String.raw`"(?:${cssEscape}|[^"\\])*"|'(?:${cssEscape}|[^'\\])*'`
const cssComment = String.raw`\/\*[\s\S]*?\*\/`
const cssReferences = new RegExp(
  String.raw`${cssComment}|@import(?:\s|${cssComment})*(${cssString})|\burl\(\s*(${cssString}|(?:${cssEscape}|[^\s'"\\)])*)\s*\)|${cssString}`,
  'giu',
)

function unquote(value: string) {
  return value.replace(/^("|')([\s\S]*)\1$/u, '$2')
}

function expectLocalCss(css: string, from: string) {
  for (const [, imported, url] of css.matchAll(cssReferences)) {
    const value = imported ?? url
    if (value === undefined) continue
    const decoded = unquote(value).replace(
      new RegExp(cssEscape, 'giu'),
      (escaped) => {
        const character = escaped.slice(1)
        if (/^[\da-f]/iu.test(character)) {
          const code = Number.parseInt(character, 16)
          return code > 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : '\ufffd'
        }
        return /[\r\n\f]/u.test(character) ? '' : character
      },
    )
    expectLocalFile(decoded, from, imported === undefined ? 'url()' : '@import')
  }
}

describe.each([
  {
    page: 'index.html',
    lang: 'de',
    switchText: 'English',
    switchHref: 'en/',
    switchLang: 'en',
    switchTarget: 'en/index.html',
    videoPath: 'videos/postfuchs-vorstellung',
    videoNotice: 'PostFuchs kommt ohne jede Funktionsgarantie.',
    outlookSection: '#ausblick',
    outlookHeading: 'Ausblick 2027',
    outlookTitles: [
      'Fragen an deine Briefe (geplant).',
      'E-Mail hinein und hinaus (geplant).',
      'Getrennte Post in einer Instanz (angedacht).',
    ],
    installSection: '#installieren',
    householdText:
      'Eine Instanz ist ein gemeinsamer Haushalt: Alle Konten sehen dieselbe Post, dieselben Zahlungen und Aufgaben. Wer PostFuchs zu zweit mit getrennter Post nutzen möchte, startet heute einfach zwei Instanzen – jede Person ihre eigene.',
  },
  {
    page: 'en/index.html',
    lang: 'en',
    switchText: 'Deutsch',
    switchHref: '../',
    switchLang: 'de',
    switchTarget: 'index.html',
    videoPath: '../videos/postfuchs-vorstellung-en',
    videoNotice:
      'PostFuchs comes with no guarantee that it will work correctly.',
    outlookSection: '#outlook',
    outlookHeading: 'Looking ahead to 2027',
    outlookTitles: [
      'Ask your letters (planned).',
      'Email in and out (planned).',
      'Separate post in one instance (under consideration).',
    ],
    installSection: '#install',
    householdText:
      'One instance is one shared household: every account sees the same post, payments and tasks. If two of you want to keep your post separate, simply run two instances today – one each.',
  },
])(
  '$page',
  ({
    page,
    lang,
    switchText,
    switchHref,
    switchLang,
    switchTarget,
    videoPath,
    videoNotice,
    outlookSection,
    outlookHeading,
    outlookTitles,
    installSection,
    householdText,
  }) => {
    const index = join(root, page)
    const html = readFileSync(index, 'utf8')
    // By default jsdom neither loads subresources nor executes scripts.
    const { document } = new JSDOM(html).window

    it('lädt aus dem HTML nur Dateien der Projekt-Webseite', () => {
      for (const element of document.querySelectorAll('*')) {
        const attributes = [
          'src',
          'poster',
          'data',
          'action',
          'formaction',
          'background',
        ]
        if (
          element.matches(
            'link:not([rel="alternate"][hreflang], [rel="canonical"])',
          ) ||
          element.namespaceURI === 'http://www.w3.org/2000/svg'
        )
          attributes.push('href', 'xlink:href')
        for (const name of attributes) {
          const value = element.getAttribute(name)
          if (value !== null)
            expectLocalFile(value, index, `${element.localName}[${name}]`)
        }
        for (const name of ['srcset', 'imagesrcset']) {
          for (const value of srcsetUrls(element.getAttribute(name) ?? ''))
            expectLocalFile(value, index, `${element.localName}[${name}]`)
        }
      }

      for (const meta of document.querySelectorAll(
        'meta[http-equiv="refresh" i]',
      )) {
        const content = meta.getAttribute('content') ?? ''
        const refresh = /^\s*[\d.]+[\s;,]+(?:url\s*=\s*)?(.+?)\s*$/isu.exec(
          content,
        )
        if (refresh)
          expectLocalFile(
            unquote(refresh[1]),
            index,
            'meta[http-equiv=refresh]',
          )
      }
    })

    it('bindet die gemeinsame style.css über einen relativen Pfad ein', () => {
      const links = document.querySelectorAll('link[rel~="stylesheet" i]')
      const files = Array.from(links, (link) =>
        fileURLToPath(
          new URL(link.getAttribute('href')!, pathToFileURL(index)),
        ),
      )
      const shared = join(root, 'style.css')
      expect(files).toContain(shared)
      expect(statSync(shared).size).toBeGreaterThan(0)
    })

    it('lädt aus CSS nur Dateien der Projekt-Webseite', () => {
      for (const style of document.querySelectorAll('style'))
        expectLocalCss(style.textContent, index)
      for (const element of document.querySelectorAll('[style]'))
        expectLocalCss(element.getAttribute('style')!, index)

      for (const entry of readdirSync(root, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.name.endsWith('.css') || entry.isDirectory()) continue
        const file = join(entry.parentPath, entry.name)
        expect(staysInSite(realpathSync(file)), relative(root, file)).toBe(true)
        expectLocalCss(readFileSync(file, 'utf8'), file)
      }
    })

    it('enthält keine Skripte, eingebetteten Seiten oder Basis-URL', () => {
      const forbidden = [
        ...document.querySelectorAll('script, iframe, object, embed, base'),
      ]
      expect(forbidden.map((element) => element.localName)).toEqual([])
    })

    it('erlaubt HTTPS, relative Adressen, Sprungmarken und den Kontakt im Impressum', () => {
      const notice = lang === 'de' ? 'impressum' : 'legal-notice'
      expect(document.querySelector(`nav a[href="#${notice}"]`)).not.toBeNull()
      const contact = document.querySelector(`footer h2#${notice} + p a`)
      const address = 'postfuchs@dev0.cloud'
      expect(contact?.textContent).toBe(address)
      for (const anchor of document.querySelectorAll('a[href]')) {
        const href = normalizedUrl(anchor.getAttribute('href')!)
        if (anchor === contact) {
          expect(href).toBe(`mailto:${address}`)
          continue
        }
        if (/^https:/iu.test(href)) continue
        if (href.startsWith('#')) {
          if (href.length > 1)
            expect(document.getElementById(href.slice(1)), href).not.toBeNull()
        } else {
          expectLocalFile(
            href.endsWith('/') ? href + 'index.html' : href,
            index,
            'href',
          )
        }
      }
    })

    it('hat die erwartete Sprache, Überschriftenfolge und Bildbeschreibungen', () => {
      expect(document.documentElement.lang).toBe(lang)
      expect(document.querySelectorAll('h1')).toHaveLength(1)
      expect(document.querySelectorAll('img:not([alt])')).toHaveLength(0)
      let previousLevel = 0
      for (const heading of document.querySelectorAll(
        'h1, h2, h3, h4, h5, h6',
      )) {
        const level = Number(heading.localName[1])
        expect(level - previousLevel, heading.textContent).toBeLessThanOrEqual(
          1,
        )
        previousLevel = level
      }
    })

    it('nennt die Hauptadresse in der jeweiligen Sprache und die Sprachvarianten', () => {
      const canonical = document.head.querySelectorAll('link[rel="canonical"]')
      expect(
        Array.from(canonical, (link) => link.getAttribute('href')),
      ).toEqual([
        lang === 'de'
          ? 'https://postfuchs.fnord.red/'
          : 'https://postfuchs.fnord.red/en/',
      ])
      const alternates = document.querySelectorAll(
        'link[rel="alternate"][hreflang]',
      )
      expect(
        Array.from(alternates, (link) => {
          expect(link.parentElement).toBe(document.head)
          return [link.getAttribute('hreflang'), link.getAttribute('href')]
        }),
      ).toEqual([
        ['de', 'https://postfuchs.fnord.red/'],
        ['en', 'https://postfuchs.fnord.red/en/'],
        ['x-default', 'https://postfuchs.fnord.red/'],
      ])
    })

    it('verlinkt in der Kopfzeile auf die vorhandene andere Sprachfassung', () => {
      const switches = document.querySelectorAll('header a[hreflang]')
      expect(switches).toHaveLength(1)
      const link = switches[0]!
      expect(link.textContent.trim()).toBe(switchText)
      expect(link.getAttribute('href')).toBe(switchHref)
      expect(link.getAttribute('hreflang')).toBe(switchLang)
      expect(link.getAttribute('lang')).toBe(switchLang)
      const target = fileURLToPath(
        new URL('index.html', new URL(link.href, pathToFileURL(index))),
      )
      expect(target).toBe(join(root, switchTarget))
      expect(statSync(target, { throwIfNoEntry: false })?.isFile()).toBe(true)
    })

    it('zeigt den Rundgang mit Untertiteln und dem Hinweis direkt darunter', () => {
      const video = document.querySelector('#video video')
      expect(video?.getAttribute('src')).toBe(`${videoPath}.mp4`)
      expect(video?.getAttribute('poster')).toBe(`${videoPath}.webp`)
      expect(video?.hasAttribute('controls')).toBe(true)
      expect(video?.hasAttribute('autoplay')).toBe(false)
      expect(video?.getAttribute('preload')).toBe('none')
      const track = video?.querySelector('track[kind="captions"]')
      expect(track?.getAttribute('srclang')).toBe(lang)
      expect(track?.getAttribute('src')).toBe(`${videoPath}.vtt`)
      const caption = video?.nextElementSibling
      expect(caption?.textContent.replace(/\s+/gu, ' ')).toContain(videoNotice)
      expect(caption?.querySelector('a[download]')?.getAttribute('href')).toBe(
        `${videoPath}.mp4`,
      )
    })

    it('zeigt den Nutzungshinweis und lässt die Spendenvorlage ausgeblendet', () => {
      expect(html.match(/VORLAGE-TOKEN/gu)).toHaveLength(1)
      const footer = document.querySelector('footer')!.textContent
      expect(footer).toContain('as is')
      expect(footer).not.toMatch(/liberapay/iu)
    })

    it('hat eine Überschrift für den Ausblick 2027', () => {
      const headings = Array.from(
        document.querySelectorAll('h2'),
        (heading) => heading.textContent,
      )
      expect(headings).toContain(outlookHeading)
    })

    it('enthält im Ausblick genau drei Punkte in der vorgegebenen Reihenfolge', () => {
      const titles = Array.from(
        document.querySelectorAll(`section${outlookSection} .cards > *`),
        (card) => card.querySelector('strong')?.textContent.trim(),
      )
      expect(titles).toEqual(outlookTitles)
    })

    it('erklärt den gemeinsamen Haushalt im Installationsabschnitt', () => {
      const section = document.querySelector(`section${installSection}`)
      expect(section?.textContent.replace(/\s+/gu, ' ').trim()).toContain(
        householdText,
      )
    })

    it('zeigt die acht Bildschirmfotos in der Sprache der Seite, auch in der Großansicht', () => {
      expect(document.querySelectorAll('section')).toHaveLength(5)
      const path = (image: Element) =>
        relative(
          root,
          fileURLToPath(
            new URL(image.getAttribute('src')!, pathToFileURL(index)),
          ),
        )
          .split(sep)
          .join('/')
      expect(
        Array.from(document.querySelectorAll('img:not(figure img)'), path),
      ).toEqual([
        'favicon.png',
        'bilder/banner.webp',
        'bilder/privat.webp',
        'bilder/maskottchen.webp',
      ])
      const directory = lang === 'en' ? 'en/bilder/fotos' : 'bilder/fotos'
      const pictures = [
        'scanner',
        'ablage',
        'brief',
        'zu-erledigen',
        'girocode',
        'vertraege',
        'absender',
        'handy',
      ]
      const buttons = document.querySelectorAll('figure > button[commandfor]')
      expect(buttons).toHaveLength(pictures.length)
      buttons.forEach((button, i) => {
        const file = `${directory}/${pictures[i]}.webp`
        const popup = document.getElementById(
          button.getAttribute('commandfor')!,
        )
        expect(path(button.querySelector('img')!)).toBe(file)
        expect(path(popup!.querySelector('img')!)).toBe(file)
        if (lang === 'en') {
          expect(
            readFileSync(join(root, file)).equals(
              readFileSync(join(root, 'bilder/fotos', `${pictures[i]}.webp`)),
            ),
            file,
          ).toBe(false)
        }
      })
    })
  },
)
