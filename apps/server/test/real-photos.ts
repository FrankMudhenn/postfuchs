import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { inflateSync } from 'node:zlib'
import { textPdf } from './pdf-fixtures.js'

const exec = promisify(execFile)

/** Whether Python with Pillow and img2pdf (the photo tools) is installed. */
export const hasPhotoTools =
  spawnSync('python3', ['-I', '-c', 'import PIL, img2pdf'], {
    stdio: 'ignore',
    timeout: 10_000,
  }).status === 0

/** Marks every piece of metadata the invented photos carry. */
export const metadataMarker = 'POSTFUCHS-AUFNAHMEDATEN'

// Turns a rendered page into an invented photo: skewed, blurred, scaled
// down, stored on its side with an EXIF orientation that turns it upright,
// and with GPS position, description, comment and XMP data.
const photoScript = String.raw`
import sys
from PIL import Image, ImageFilter
source, target, skew, blur, scale, orientation, metadata, fmt = sys.argv[1:9]
page = Image.open(source).convert('RGB')
if float(scale) != 1:
    page = page.resize((round(page.size[0] * float(scale)), round(page.size[1] * float(scale))))
if float(skew):
    page = page.rotate(float(skew), resample=Image.BICUBIC, expand=True, fillcolor=(255, 255, 255))
if float(blur):
    page = page.filter(ImageFilter.GaussianBlur(float(blur)))
options = {}
if fmt == 'JPEG':
    exif = Image.Exif()
    if int(orientation) == 6:
        # Stored turned left; EXIF orientation 6 turns it back upright.
        page = page.rotate(90, expand=True)
        exif[0x0112] = 6
    if metadata == '1':
        marker = sys.argv[9]
        exif[0x010E] = marker
        exif[0x8825] = {1: 'N', 2: (52.0, 31.0, 12.5), 3: 'E', 4: (13.0, 24.0, 18.0), 0x1B: b'ASCII\0\0\0' + marker.encode()}
        options['comment'] = marker.encode()
    options['exif'] = exif.tobytes()
    options['quality'] = 90
if fmt == 'MPO':
    # Like a phone JPEG with a second picture (MPF, e.g. an HDR gain map).
    gain_map = page.resize((page.size[0] // 4, page.size[1] // 4))
    page.save(target, 'MPO', save_all=True, append_images=[gain_map], quality=90)
elif fmt == 'PNG16':
    # Dark grey text (20000) on light grey: all above 255, so cutting
    # instead of scaling would leave a white page.
    page.convert('L').convert('I').point(lambda value: 20000 + value * 160).save(target, 'PNG')
elif fmt == 'PNG16D':
    # Dark grey text (8000) on a darker background (2000) that is marked as
    # transparent: shown on white paper, the text is easy to read.
    grey = page.convert('L').convert('I').point(lambda value: 2000 + (255 - value) * 23.5)
    grey.save(target, 'PNG', transparency=2000)
elif fmt == 'PNG16T':
    # The same with the background grey marked as transparent (tRNS).
    grey = page.convert('L').convert('I').point(lambda value: 20000 + value * 160)
    grey.save(target, 'PNG', transparency=60800)
else:
    page.save(target, fmt, **options)
    if fmt == 'JPEG' and metadata == '1':
        # XMP written by hand right after the start, as phones do: older
        # Pillow versions cannot write it themselves.
        xmp = b'http://ns.adobe.com/xap/1.0/\0' + ('<x:xmpmeta xmlns:x="adobe:ns:meta/">' + marker + '</x:xmpmeta>').encode()
        data = open(target, 'rb').read()
        segment = b'\xff\xe1' + (len(xmp) + 2).to_bytes(2, 'big') + xmp
        open(target, 'wb').write(data[:2] + segment + data[2:])
`

export type PhotoOptions = {
  skew?: number
  blur?: number
  scale?: number
  /** EXIF orientation 6: stored on its side, shown upright. */
  turned?: boolean
  metadata?: boolean
  format?: 'JPEG' | 'PNG' | 'WEBP' | 'MPO' | 'PNG16' | 'PNG16T' | 'PNG16D'
}

/** An invented photo of a letter with the given lines, rendered at 200 dpi. */
export async function realPhoto(lines: string[], options: PhotoOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-foto-'))
  try {
    const pdf = join(directory, 'brief.pdf')
    await writeFile(pdf, textPdf(lines))
    await exec(
      'pdftoppm',
      ['-png', '-r', '200', '-singlefile', pdf, join(directory, 'seite')],
      { timeout: 20_000 },
    )
    const target = join(directory, 'foto')
    await exec(
      'python3',
      [
        '-I',
        '-c',
        photoScript,
        join(directory, 'seite.png'),
        target,
        String(options.skew ?? 0),
        String(options.blur ?? 0),
        String(options.scale ?? 1),
        options.turned ? '6' : '1',
        options.metadata ? '1' : '0',
        options.format ?? 'JPEG',
        metadataMarker,
      ],
      { timeout: 60_000 },
    )
    return await readFile(target)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * The bytes of a PDF together with its decompressed streams, so a search
 * also finds what a Flate filter would hide.
 */
export function pdfSearchText(pdf: Buffer) {
  const parts = [pdf]
  let offset = 0
  for (;;) {
    const start = pdf.indexOf('stream', offset, 'latin1')
    if (start < 0) break
    const dataStart = start + (pdf[start + 6] === 0x0d ? 8 : 7)
    const end = pdf.indexOf('endstream', dataStart, 'latin1')
    if (end < 0) break
    try {
      parts.push(inflateSync(pdf.subarray(dataStart, end)))
    } catch {
      // Not a Flate stream (e.g. a JPEG image), already searched as is.
    }
    offset = end + 9
  }
  return Buffer.concat(parts)
}
