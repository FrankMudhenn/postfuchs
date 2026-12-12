// Regenerates the invented protected test PDFs in this folder (issue #16).
// Needs Ghostscript (gs) and OpenSSL. Run from the repository root:
//   node apps/server/test/fixtures/erzeugen.mjs
// The signing key is created for each run and deleted afterwards; it never
// lands in the repository. The PDFs are committed as fixed files, so the tests
// do not depend on these tools.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))

function pdf(objects) {
  const chunks = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  const offsets = []
  let offset = chunks[0].length
  for (const [index, object] of objects.entries()) {
    offsets.push(offset)
    const chunk = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      Buffer.from(object, 'latin1'),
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

function content(lines) {
  const text = lines
    .map((line, index) => `1 0 0 1 72 ${680 - index * 40} Tm (${line}) Tj`)
    .join('\n')
  const bytes = `BT\n/F1 24 Tf\n${text}\nET`
  return `<< /Length ${Buffer.byteLength(bytes, 'latin1')} >>\nstream\n${bytes}\nendstream`
}

const font =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'

function textPdf(lines) {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    content(lines),
    font,
  ])
}

async function encrypt(workspace, lines, passwords, name) {
  const plain = join(workspace, `${name}-klar.pdf`)
  const output = join(here, name)
  await writeFile(plain, textPdf(lines))
  await exec('gs', [
    '-q',
    '-dNOPAUSE',
    '-dBATCH',
    '-dSAFER',
    '-sDEVICE=pdfwrite',
    ...passwords,
    `-sOutputFile=${output}`,
    plain,
  ])
}

const contentsLength = 16384
const placeholder = '0'.repeat(10)

/** A PDF with a detached PKCS#7 signature over the whole file. */
async function signedPdf(workspace, lines) {
  const key = join(workspace, 'schluessel.pem')
  const certificate = join(workspace, 'zertifikat.pem')
  await exec('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '3650',
    '-subj',
    '/CN=Erfundene Testsignatur PostFuchs',
    '-keyout',
    key,
    '-out',
    certificate,
  ])
  const unsigned = pdf([
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /SigFlags 3 >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [6 0 R] >>',
    content(lines),
    font,
    '<< /Type /Annot /Subtype /Widget /FT /Sig /T (Signatur1) /Rect [0 0 0 0] /F 132 /P 3 0 R /V 7 0 R >>',
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached ` +
      `/Name (Erfundene Testperson) /M (D:20261122000000Z) ` +
      `/ByteRange [0 ${placeholder} ${placeholder} ${placeholder}] ` +
      `/Contents <${'0'.repeat(contentsLength)}> >>`,
  ])
  const text = unsigned.toString('latin1')
  const start = text.indexOf(`/Contents <${'0'.repeat(contentsLength)}>`) + 10
  const end = start + contentsLength + 2
  const pad = (value) => String(value).padStart(10, '0')
  const ranged = Buffer.from(
    text.replace(
      `/ByteRange [0 ${placeholder} ${placeholder} ${placeholder}]`,
      `/ByteRange [0 ${pad(start)} ${pad(end)} ${pad(unsigned.length - end)}]`,
    ),
    'latin1',
  )
  const signedData = join(workspace, 'signiert.bin')
  const signature = join(workspace, 'signatur.der')
  await writeFile(
    signedData,
    Buffer.concat([ranged.subarray(0, start), ranged.subarray(end)]),
  )
  await exec('openssl', [
    'cms',
    '-sign',
    '-binary',
    '-md',
    'sha256',
    '-outform',
    'DER',
    '-in',
    signedData,
    '-signer',
    certificate,
    '-inkey',
    key,
    '-out',
    signature,
  ])
  const hex = (await readFile(signature)).toString('hex')
  if (hex.length > contentsLength) throw new Error('signature too long')
  ranged.write(hex.padEnd(contentsLength, '0'), start + 1, 'latin1')
  return ranged
}

const workspace = await mkdtemp(join(tmpdir(), 'postfuchs-fixtures-'))
try {
  // Owner password only: opens without a password, but nothing is permitted.
  await encrypt(
    workspace,
    ['Erfundene Stadtwerke Musterhausen', 'Rechteschutzprobe 4417'],
    [
      '-sOwnerPassword=erfundenEigner',
      '-dEncryptionR=3',
      '-dKeyLength=128',
      '-dPermissions=-3904',
    ],
    'rechteschutz.pdf',
  )
  // Needs a password to open at all.
  await encrypt(
    workspace,
    ['Erfundene Musterkasse', 'Passwortprobe 6631'],
    ['-sOwnerPassword=erfundenEigner', '-sUserPassword=erfundenNutzer'],
    'oeffnen-passwort.pdf',
  )
  await writeFile(
    join(here, 'signiert.pdf'),
    await signedPdf(workspace, [
      'Erfundenes Amt Musterhausen',
      'Signaturprobe 5523',
    ]),
  )
} finally {
  await rm(workspace, { recursive: true, force: true })
}
