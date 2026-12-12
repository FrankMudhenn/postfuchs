import { describe, expect, it } from 'vitest'
import {
  checkPhoto,
  looksLikePhotoBundle,
  photoBundleParts,
  PhotoBundleError,
  readPhotoBundle,
  sniffImage,
} from './photos.js'

const bytes = (...values: (number | string)[]) =>
  Uint8Array.from(
    values.flatMap((value) =>
      typeof value === 'string'
        ? [...value].map((character) => character.charCodeAt(0))
        : [value],
    ),
  )

// A JPEG start: SOI, an APP0 (JFIF) and an APP1 segment, then the frame
// header SOF0 with 3000 rows and 4000 columns (0x0BB8, 0x0FA0).
const jpegHead = bytes(
  0xff,
  0xd8,
  0xff,
  0xe0,
  0x00,
  0x10,
  'JFIF',
  0,
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  0,
  0,
  0xff,
  0xe1,
  0x00,
  0x08,
  'Exif',
  0,
  0,
  0xff,
  0xc0,
  0x00,
  0x11,
  0x08,
  0x0b,
  0xb8,
  0x0f,
  0xa0,
  0x03,
)

function pngHead(width: number, height: number) {
  const head = new Uint8Array(33)
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  head.set(bytes('IHDR'), 12)
  new DataView(head.buffer).setUint32(16, width)
  new DataView(head.buffer).setUint32(20, height)
  return head
}

describe('sniffImage', () => {
  it('recognises a JPEG by its content and reads its size from the frame header', () => {
    expect(sniffImage(jpegHead)).toEqual({
      format: 'jpeg',
      width: 4000,
      height: 3000,
    })
  })

  it('does not report a size for a JPEG whose image data starts before any frame header', () => {
    const scanFirst = bytes(
      0xff,
      0xd8,
      0xff,
      0xda,
      0x00,
      0x08,
      1,
      2,
      3,
      4,
      5,
      6,
    )
    expect(sniffImage(scanFirst)).toEqual({ format: 'jpeg' })
  })

  it('recognises PNG and reads width and height from IHDR', () => {
    expect(sniffImage(pngHead(1240, 1754))).toEqual({
      format: 'png',
      width: 1240,
      height: 1754,
    })
  })

  it('reads the size of lossy, lossless and extended WebP', () => {
    const lossy = new Uint8Array(30)
    lossy.set(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8 ', 0, 0, 0, 0))
    // Frame tag, start code, then 14-bit width 1600 (0x0640) and height 1200 (0x04B0).
    lossy.set([0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x06, 0xb0, 0x04], 20)
    expect(sniffImage(lossy)).toEqual({
      format: 'webp',
      width: 1600,
      height: 1200,
    })

    const lossless = new Uint8Array(30)
    lossless.set(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8L', 0, 0, 0, 0, 0x2f))
    // width-1 = 99 and height-1 = 49 packed into 14-bit fields: 99 | 49 << 14.
    lossless.set([0x63, 0x40, 0x0c, 0x00], 21)
    expect(sniffImage(lossless)).toEqual({
      format: 'webp',
      width: 100,
      height: 50,
    })

    const extended = new Uint8Array(30)
    extended.set(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8X', 0, 0, 0, 0, 0))
    // Canvas width-1 = 2999 (0x000BB7), height-1 = 3999 (0x000F9F).
    extended.set([0xb7, 0x0b, 0x00, 0x9f, 0x0f, 0x00], 24)
    expect(sniffImage(extended)).toEqual({
      format: 'webp',
      width: 3000,
      height: 4000,
    })

    const animated = extended.slice()
    animated[20] = 0x02
    expect(sniffImage(animated)).toEqual({ format: 'webp' })
  })

  it('recognises HEIC and AVIF containers without reading them', () => {
    expect(sniffImage(bytes(0, 0, 0, 24, 'ftypheic', 0, 0, 0, 0))).toEqual({
      format: 'heif',
    })
    expect(sniffImage(bytes(0, 0, 0, 24, 'ftypavif', 0, 0, 0, 0))).toEqual({
      format: 'heif',
    })
    // An MP4 video is not an image.
    expect(sniffImage(bytes(0, 0, 0, 24, 'ftypisom', 0, 0, 0, 0))).toBe(
      undefined,
    )
  })

  it('ignores the name: a PDF or text is no image', () => {
    expect(sniffImage(bytes('%PDF-1.7\n'))).toBe(undefined)
    expect(sniffImage(bytes('Hallo, ich bin ein Bild.'))).toBe(undefined)
    expect(sniffImage(new Uint8Array())).toBe(undefined)
  })
})

/** Checks bytes as a photo of the given size (may differ from the bytes). */
function check(head: Uint8Array, size: number) {
  return checkPhoto(
    async (offset, length) => head.slice(offset, offset + length),
    size,
  )
}

describe('checkPhoto', () => {
  it('finds the size of a JPEG behind more than 1 MB of metadata blocks', async () => {
    // 40 APP1 blocks of 64 KB each (e.g. a depth map in extended XMP), then
    // the frame header with 3000 rows and 4000 columns.
    const block = new Uint8Array(2 + 65_535)
    block.set([0xff, 0xe1, 0xff, 0xff])
    const parts = [bytes(0xff, 0xd8)]
    for (let index = 0; index < 40; index += 1) parts.push(block)
    parts.push(
      bytes(0xff, 0xc0, 0x00, 0x11, 0x08, 0x0b, 0xb8, 0x0f, 0xa0, 0x03),
    )
    const photo = new Uint8Array(
      parts.reduce((sum, part) => sum + part.length, 0),
    )
    let offset = 0
    for (const part of parts) {
      photo.set(part, offset)
      offset += part.length
    }
    expect(photo.length).toBeGreaterThan(2_500_000)
    expect(await check(photo, photo.length)).toEqual({ format: 'jpeg' })
    // 7000 × 8000 = 56 megapixels behind the same blocks: refused.
    photo.set([0x1b, 0x58, 0x1f, 0x40], photo.length - 5)
    expect(await check(photo, photo.length)).toEqual({
      problem: 'too-many-pixels',
    })
  })

  it('accepts a supported photo within the limits', async () => {
    expect(await check(pngHead(4000, 3000), 5_000_000)).toEqual({
      format: 'png',
    })
  })

  it('refuses other files, HEIC, too many bytes and too many pixels before decoding', async () => {
    expect(await check(bytes('%PDF-1.7'), 100)).toEqual({
      problem: 'not-image',
    })
    expect(
      await check(bytes(0, 0, 0, 24, 'ftypheic', 0, 0, 0, 0), 100),
    ).toEqual({ problem: 'heif' })
    // 25 MB is the limit.
    expect(await check(pngHead(100, 100), 26_214_401)).toEqual({
      problem: 'too-large',
    })
    expect(await check(pngHead(100, 100), 26_214_400)).toEqual({
      format: 'png',
    })
    // 8000 × 7000 = 56 megapixels; 50 are allowed.
    expect(await check(pngHead(8000, 7000), 1000)).toEqual({
      problem: 'too-many-pixels',
    })
    expect(await check(pngHead(8000, 6250), 1000)).toEqual({ format: 'png' })
    // A tiny file claiming a gigantic picture (a decompression bomb).
    expect(await check(pngHead(30_000, 100), 1000)).toEqual({
      problem: 'too-many-pixels',
    })
    expect(await check(pngHead(0, 100), 1000)).toEqual({
      problem: 'unreadable',
    })
    expect(
      await check(bytes(0xff, 0xd8, 0xff, 0xda, 0, 8, 1, 2, 3, 4, 5, 6), 100),
    ).toEqual({ problem: 'unreadable' })
  })
})

function join(parts: Uint8Array[]) {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

const firstPhoto = bytes(0xff, 0xd8, 0xff, 1, 2)
const secondPhoto = new Uint8Array(600).fill(7)

function sampleBundle() {
  return join(
    photoBundleParts([
      { bytes: firstPhoto, format: 'jpeg', rotation: 90 },
      { bytes: secondPhoto, format: 'png', rotation: 0 },
    ]),
  )
}

const reader = (bundle: Uint8Array) => async (offset: number, length: number) =>
  bundle.slice(offset, offset + length)

const ascii = (bundle: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bundle.subarray(start, start + length))

// The tar header checksum as defined by POSIX: the sum of all header bytes
// with the checksum field counted as spaces.
function withChecksum(bundle: Uint8Array, headerOffset: number) {
  const header = bundle.subarray(headerOffset, headerOffset + 512)
  header.fill(0x20, 148, 156)
  const sum = header.reduce((total, byte) => total + byte, 0)
  header.set(bytes(sum.toString(8).padStart(6, '0'), 0, ' '), 148)
  return bundle
}

describe('photo bundle', () => {
  it('writes a POSIX tar file that GNU tar and Python read (fixed values from both)', () => {
    const bundle = sampleBundle()
    // Two headers, 512 + 1024 bytes of data, two zero blocks at the end.
    expect(bundle.length).toBe(3584)
    expect(ascii(bundle, 0, 18)).toBe('seite-001-d090.jpg')
    expect(ascii(bundle, 124, 12)).toBe('00000000005\0')
    // `tar -tvf` and Python's tarfile accepted this checksum.
    expect(ascii(bundle, 148, 8)).toBe('010521\0 ')
    expect(ascii(bundle, 257, 8)).toBe('ustar\u000000')
    // The photos themselves are unchanged.
    expect([...bundle.subarray(512, 517)]).toEqual([0xff, 0xd8, 0xff, 1, 2])
    expect(ascii(bundle, 1024, 18)).toBe('seite-002-d000.png')
    expect(bundle.subarray(1536, 2136).every((byte) => byte === 7)).toBe(true)
    expect(bundle.subarray(2136).every((byte) => byte === 0)).toBe(true)
    expect(looksLikePhotoBundle(bundle)).toBe(true)
  })

  it('reads the pages in order with their rotation and position', async () => {
    const bundle = sampleBundle()
    await expect(
      readPhotoBundle(bundle.length, reader(bundle)),
    ).resolves.toEqual([
      { offset: 512, size: 5, format: 'jpeg', rotation: 90 },
      { offset: 1536, size: 600, format: 'png', rotation: 0 },
    ])
  })

  const refusals: [string, (bundle: Uint8Array) => Uint8Array][] = [
    [
      'a header changed after writing (wrong checksum)',
      (bundle) => {
        // Still a valid name (rotation 0 instead of 90); only the
        // checksum shows the change.
        bundle.set(bytes('000'), 11)
        return bundle
      },
    ],
    [
      'pages out of order',
      (bundle) => {
        bundle.set(bytes('seite-003-d000.png'), 1024)
        return withChecksum(bundle, 1024)
      },
    ],
    [
      'a symbolic link',
      (bundle) => {
        bundle[156] = 0x32
        bundle.set(bytes('/etc/passwd'), 157)
        return withChecksum(bundle, 0)
      },
    ],
    [
      'a path instead of a page name',
      (bundle) => {
        bundle.set(bytes('../seite-001-d090.jpg'), 0)
        return withChecksum(bundle, 0)
      },
    ],
    [
      'a rotation that is not a right angle',
      (bundle) => {
        bundle.set(bytes('seite-001-d045.jpg'), 0)
        return withChecksum(bundle, 0)
      },
    ],
    [
      'data hidden in the padding',
      (bundle) => {
        bundle[600] = 1
        return bundle
      },
    ],
    [
      'data after the end marker',
      (bundle) => join([bundle, new Uint8Array(512)]),
    ],
    ['a missing end marker', (bundle) => bundle.slice(0, 2560)],
    ['a cut-off file', (bundle) => bundle.slice(0, 1000)],
    ['nothing but the end marker', () => new Uint8Array(1536)],
  ]

  for (const [problem, change] of refusals) {
    it(`refuses ${problem}`, async () => {
      const bundle = change(sampleBundle())
      const result = readPhotoBundle(bundle.length, reader(bundle))
      await expect(result).rejects.toBeInstanceOf(PhotoBundleError)
      await expect(result).rejects.toMatchObject({ code: 'invalid' })
    })
  }

  it('refuses more than 20 pages', async () => {
    const pages = Array.from({ length: 21 }, () => ({
      bytes: firstPhoto,
      format: 'jpeg' as const,
      rotation: 0 as const,
    }))
    const bundle = join(photoBundleParts(pages))
    await expect(
      readPhotoBundle(bundle.length, reader(bundle)),
    ).rejects.toMatchObject({ code: 'too-many-pages' })
    const twenty = join(photoBundleParts(pages.slice(0, 20)))
    await expect(
      readPhotoBundle(twenty.length, reader(twenty)),
    ).resolves.toHaveLength(20)
  })

  it('refuses a page larger than 25 MB from its header alone', async () => {
    const bundle = sampleBundle()
    // 25 MB + 1 byte = 26214401 = 0o144000001.
    bundle.set(bytes('00144000001'), 1024 + 124)
    withChecksum(bundle, 1024)
    await expect(
      readPhotoBundle(64 * 1024 * 1024, reader(bundle)),
    ).rejects.toMatchObject({ code: 'too-large', page: 2 })
  })
})
