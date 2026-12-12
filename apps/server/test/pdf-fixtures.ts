import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const width = 612
const height = 792

function pdf(objects: (string | Buffer)[]) {
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  const offsets: number[] = []
  let offset = chunks[0]!.length
  for (const [index, object] of objects.entries()) {
    offsets.push(offset)
    const chunk = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      Buffer.from(object),
      Buffer.from('\nendobj\n'),
    ])
    chunks.push(chunk)
    offset += chunk.length
  }
  const xref = offsets
    .map((start) => `${String(start).padStart(10, '0')} 00000 n \n`)
    .join('')
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
    ),
  )
  return Buffer.concat(chunks)
}

function stream(bytes: Buffer, dictionary = '') {
  return Buffer.concat([
    Buffer.from(`<< /Length ${bytes.length} ${dictionary} >>\nstream\n`),
    bytes,
    Buffer.from('\nendstream'),
  ])
}

function page(
  resources: string,
  contents = 4,
  pageWidth = width,
  pageHeight = height,
) {
  return (
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
    `/Resources << ${resources} >> /Contents ${contents} 0 R >>`
  )
}

const catalog = '<< /Type /Catalog /Pages 2 0 R >>'
const pageTree = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'

function textStream(lines: string[], firstLine = 680) {
  const escaped = lines.map((line) => line.replace(/[\\()]/gu, '\\$&'))
  const text = escaped
    .map(
      (line, index) => `1 0 0 1 72 ${firstLine - index * 40} Tm (${line}) Tj`,
    )
    .join('\n')
  return stream(Buffer.from(`BT\n/F1 28 Tf\n${text}\nET`, 'latin1'))
}

export function textPdf(lines: string[], landscapePage?: string[]) {
  const font = '/Font << /F1 5 0 R >>'
  const objects: (string | Buffer)[] = [
    catalog,
    landscapePage
      ? '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>'
      : pageTree,
    page(font),
    textStream(lines),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  if (landscapePage)
    objects.push(page(font, 7, height, width), textStream(landscapePage, 500))
  return pdf(objects)
}

export function dynamicXfaPdf() {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R /NeedsRendering true /AcroForm << /Fields [] /XFA [(template) 5 0 R] >> >>',
    pageTree,
    page(''),
    stream(Buffer.alloc(0)),
    stream(
      Buffer.from(
        '<template xmlns="http://www.xfa.org/schema/xfa-template/2.8/"><subform><draw><value><text>Musteramt Antrag 7781</text></value></draw></subform></template>',
      ),
    ),
  ])
}

export const brokenPdf = Buffer.from(
  '%PDF-1.4\nErfundener defekter Testinhalt\n%%EOF\n',
)
export const incompletePdf = Buffer.from(
  '%PDF-1.4\nErfundener abgeschnittener Testinhalt',
)

export async function scannedPdf(lines: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-pdf-'))
  try {
    const original = join(directory, 'text.pdf')
    const image = join(directory, 'bild')
    await writeFile(original, textPdf(lines))
    const dpi = 150
    await exec(
      'pdftoppm',
      ['-jpeg', '-r', String(dpi), '-singlefile', original, image],
      { timeout: 10_000 },
    )
    const jpeg = await readFile(`${image}.jpg`)
    return pdf([
      catalog,
      pageTree,
      page('/XObject << /Scan 5 0 R >>'),
      stream(Buffer.from(`q\n${width} 0 0 ${height} 0 0 cm\n/Scan Do\nQ`)),
      stream(
        jpeg,
        '/Type /XObject /Subtype /Image /Filter /DCTDecode /ColorSpace /DeviceRGB /BitsPerComponent 8 ' +
          `/Width ${Math.ceil((width * dpi) / 72)} /Height ${Math.ceil((height * dpi) / 72)}`,
      ),
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** Password-protected copy of an invented text PDF, produced with Ghostscript. */
export async function encryptedPdf(lines: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-pdf-'))
  try {
    const original = join(directory, 'text.pdf')
    const encrypted = join(directory, 'verschluesselt.pdf')
    await writeFile(original, textPdf(lines))
    await exec(
      'gs',
      [
        '-q',
        '-dNOPAUSE',
        '-dBATCH',
        '-dSAFER',
        '-sDEVICE=pdfwrite',
        '-sOwnerPassword=erfundenEigner',
        '-sUserPassword=erfundenNutzer',
        `-sOutputFile=${encrypted}`,
        original,
      ],
      { timeout: 30_000 },
    )
    return await readFile(encrypted)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
