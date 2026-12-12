/**
 * Photos of a letter (#26): recognising image files by their content and the
 * bundle format that carries several photos as one letter.
 *
 * The bundle is a plain POSIX tar file in one fixed layout. The browser
 * writes it, the server checks it strictly and puts it into the scan folder
 * like a scanned PDF, and the archive keeps it unchanged: every photo stays
 * byte for byte inside it, and any archive tool can unpack it.
 */

/** Largest single photo (25 MB). */
export const maxPhotoBytes = 25 * 1024 * 1024
/** Most pages of one photo letter. */
export const maxPhotoPages = 20
/** Largest photo letter as a whole (100 MB). */
export const maxPhotoUploadBytes = 100 * 1024 * 1024
/** Most pixels of one photo (50 megapixels), checked before decoding it. */
export const maxPhotoPixels = 50_000_000
/** Longest side of one photo in pixels. */
export const maxPhotoSide = 20_000
/** Bytes read from the start of a photo to recognise it and its size. */
const photoHeadBytes = 1024 * 1024

export type PhotoFormat = 'jpeg' | 'png' | 'webp'
export type PhotoRotation = 0 | 90 | 180 | 270

export const photoExtensions: Record<PhotoFormat, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
}

type ImageSniff =
  /** Without a size if it could not be read: such a photo is never decoded. */
  | { format: PhotoFormat; width?: number; height?: number }
  /** HEIC, HEIF or AVIF: recognised, but not supported (yet). */
  | { format: 'heif' }

export type PhotoProblem =
  'not-image' | 'heif' | 'too-large' | 'too-many-pixels' | 'unreadable'

/** Messages for the household, shared by the browser and the server. */
export const photoProblemMessages: Record<PhotoProblem, string> = {
  'not-image':
    'Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.',
  heif: 'HEIC-Fotos kann PostFuchs noch nicht lesen. Stell die Kamera am Handy auf JPEG um („Kompatibel“ statt „Hohe Effizienz“) oder wähle ein anderes Foto.',
  'too-large': 'Das Foto ist zu groß. Erlaubt sind höchstens 25 MB je Foto.',
  'too-many-pixels':
    'Das Foto hat zu viele Bildpunkte. Erlaubt sind höchstens 50 Megapixel.',
  unreadable: 'Das Foto ist beschädigt und kann nicht gelesen werden.',
}

const heifBrands = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'mif1',
  'msf1',
  'avif',
  'avis',
])

function ascii(bytes: Uint8Array, start: number, length: number) {
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]) {
  return (
    bytes.length >= prefix.length &&
    prefix.every((byte, index) => bytes[index] === byte)
  )
}

const uint16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!
const uint16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)
const uint24le = (b: Uint8Array, i: number) =>
  b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)
const uint32be = (b: Uint8Array, i: number) =>
  ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!

/** Width and height from the frame header (SOFn) of a JPEG. */
function jpegSize(bytes: Uint8Array) {
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined
    const marker = bytes[offset + 1]!
    // Fill bytes before a marker.
    if (marker === 0xff) {
      offset += 1
      continue
    }
    // Markers without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    // Image data or the end before any frame header: not a usable JPEG.
    if (marker === 0xd8 || marker === 0xd9 || marker === 0xda) return undefined
    const length = uint16be(bytes, offset + 2)
    if (length < 2) return undefined
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (frame) {
      if (length < 7 || offset + 9 > bytes.length) return undefined
      return {
        height: uint16be(bytes, offset + 5),
        width: uint16be(bytes, offset + 7),
      }
    }
    offset += 2 + length
  }
  return undefined
}

function webpSize(bytes: Uint8Array) {
  if (bytes.length < 30) return undefined
  const chunk = ascii(bytes, 12, 4)
  if (chunk === 'VP8 ') {
    if (!(bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a))
      return undefined
    return {
      width: uint16le(bytes, 26) & 0x3fff,
      height: uint16le(bytes, 28) & 0x3fff,
    }
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return undefined
    const bits =
      bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X') {
    // Animations are not letters.
    if (bytes[20]! & 0x02) return undefined
    return { width: uint24le(bytes, 24) + 1, height: uint24le(bytes, 27) + 1 }
  }
  return undefined
}

/**
 * Recognises an image by its first bytes (never by its name or the type a
 * browser claims) and reads its size from the header, without decoding.
 * Returns undefined for anything else.
 */
export function sniffImage(head: Uint8Array): ImageSniff | undefined {
  if (startsWith(head, [0xff, 0xd8, 0xff])) {
    return { format: 'jpeg', ...jpegSize(head) }
  }
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    if (head.length < 24 || ascii(head, 12, 4) !== 'IHDR')
      return { format: 'png' }
    return {
      format: 'png',
      width: uint32be(head, 16),
      height: uint32be(head, 20),
    }
  }
  if (
    head.length >= 16 &&
    ascii(head, 0, 4) === 'RIFF' &&
    ascii(head, 8, 4) === 'WEBP'
  ) {
    return { format: 'webp', ...webpSize(head) }
  }
  if (
    head.length >= 12 &&
    ascii(head, 4, 4) === 'ftyp' &&
    heifBrands.has(ascii(head, 8, 4))
  ) {
    return { format: 'heif' }
  }
  return undefined
}

/** Reads `length` bytes at `offset` (fewer at the end of the file). */
type ByteReader = (offset: number, length: number) => Promise<Uint8Array>

/**
 * Width and height of a JPEG whose frame header lies beyond the first
 * bytes (e.g. after large XMP or depth map blocks): the segments are walked
 * by their lengths, reading only their headers.
 */
async function jpegSizeAt(read: ByteReader, size: number) {
  let offset = 2
  for (let step = 0; step < 100_000 && offset + 4 <= size; step += 1) {
    const at = await read(offset, 9)
    if (at.length < 4 || at[0] !== 0xff) return undefined
    const marker = at[1]!
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0xda) return undefined
    const length = uint16be(at, 2)
    if (length < 2) return undefined
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (frame) {
      if (length < 7 || at.length < 9) return undefined
      return { height: uint16be(at, 5), width: uint16be(at, 7) }
    }
    offset += 2 + length
  }
  return undefined
}

/**
 * Checks one photo before anything decodes it: a supported format by its
 * content, within the size limits, and with a readable, bounded pixel size.
 */
export async function checkPhoto(
  read: ByteReader,
  size: number,
): Promise<{ format: PhotoFormat } | { problem: PhotoProblem }> {
  const image = sniffImage(await read(0, Math.min(size, photoHeadBytes)))
  if (!image) return { problem: 'not-image' }
  if (image.format === 'heif') return { problem: 'heif' }
  if (size > maxPhotoBytes) return { problem: 'too-large' }
  const { width, height } =
    image.format === 'jpeg' && !image.width
      ? ((await jpegSizeAt(read, size)) ?? {})
      : image
  if (!width || !height) return { problem: 'unreadable' }
  if (
    width > maxPhotoSide ||
    height > maxPhotoSide ||
    width * height > maxPhotoPixels
  )
    return { problem: 'too-many-pixels' }
  return { format: image.format }
}

// --- Bundle (tar) ---------------------------------------------------------

const block = 512
const encoder = new TextEncoder()
/** Member names: page number, the household's rotation, the format. */
const memberPattern = /^seite-(\d{3})-d(000|090|180|270)\.(jpg|png|webp)$/u
const fixedFields = {
  mode: '0000444\0',
  owner: '0000000\0',
  mtime: '00000000000\0',
}

type PhotoBundlePage = {
  bytes: Uint8Array
  format: PhotoFormat
  rotation: PhotoRotation
}

function photoMemberName(
  page: number,
  rotation: PhotoRotation,
  format: PhotoFormat,
) {
  return `seite-${String(page).padStart(3, '0')}-d${String(rotation).padStart(3, '0')}.${photoExtensions[format]}`
}

function checksum(header: Uint8Array) {
  let sum = 0
  for (let index = 0; index < block; index += 1)
    sum += index >= 148 && index < 156 ? 0x20 : header[index]!
  return sum
}

/** The tar header of one page, for writers that place the photo themselves. */
export function photoMemberHeader(
  page: number,
  rotation: PhotoRotation,
  format: PhotoFormat,
  size: number,
) {
  return memberHeader(photoMemberName(page, rotation, format), size)
}

/** Bytes a page takes in a bundle: header plus photo, padded to 512. */
export function photoMemberLength(size: number) {
  return block + Math.ceil(size / block) * block
}

/** Length of the end marker of a bundle. */
export const photoBundleEndLength = 2 * block

function memberHeader(name: string, size: number) {
  const header = new Uint8Array(block)
  const put = (offset: number, value: string) =>
    header.set(encoder.encode(value), offset)
  put(0, name)
  put(100, fixedFields.mode)
  put(108, fixedFields.owner)
  put(116, fixedFields.owner)
  put(124, `${size.toString(8).padStart(11, '0')}\0`)
  put(136, fixedFields.mtime)
  put(156, '0')
  put(257, 'ustar\0')
  put(263, '00')
  put(148, `${checksum(header).toString(8).padStart(6, '0')}\0 `)
  return header
}

/**
 * The parts of a bundle in page order, ready to be joined (e.g. as a Blob,
 * without copying the photos). The photos themselves are not changed.
 */
export function photoBundleParts(pages: readonly PhotoBundlePage[]) {
  const parts: Uint8Array[] = []
  pages.forEach((page, index) => {
    parts.push(
      memberHeader(
        photoMemberName(index + 1, page.rotation, page.format),
        page.bytes.length,
      ),
      page.bytes,
    )
    const padding = (block - (page.bytes.length % block)) % block
    if (padding) parts.push(new Uint8Array(padding))
  })
  parts.push(new Uint8Array(2 * block))
  return parts
}

type BundleEntry = {
  /** Offset of the photo's bytes within the bundle. */
  offset: number
  size: number
  format: PhotoFormat
  rotation: PhotoRotation
}

export class PhotoBundleError extends Error {
  constructor(
    readonly code: 'invalid' | 'too-many-pages' | 'too-large',
    /** The page concerned (1-based), if any. */
    readonly page?: number,
  ) {
    super(code)
  }
}

const formatOfExtension: Record<string, PhotoFormat> = {
  jpg: 'jpeg',
  png: 'png',
  webp: 'webp',
}

function isZero(bytes: Uint8Array) {
  return bytes.every((byte) => byte === 0)
}

function field(header: Uint8Array, start: number, length: number) {
  return ascii(header, start, length)
}

/**
 * Reads the table of contents of a bundle and accepts exactly the layout
 * written by photoBundleParts: regular files with the page names in order,
 * fixed header fields, valid checksums, zero padding, and the end marker
 * right at the end of the file. Anything else (links, other names, extra
 * data) is refused. The photos themselves are checked separately.
 */
export async function readPhotoBundle(
  size: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<BundleEntry[]> {
  const invalid = (page?: number) => new PhotoBundleError('invalid', page)
  if (size % block !== 0 || size < 3 * block) throw invalid()
  const entries: BundleEntry[] = []
  let offset = 0
  for (;;) {
    if (offset + 2 * block > size) throw invalid()
    const header = await read(offset, block)
    if (header.length !== block) throw invalid()
    if (isZero(header)) {
      const second = await read(offset + block, block)
      if (
        entries.length === 0 ||
        offset + 2 * block !== size ||
        second.length !== block ||
        !isZero(second)
      )
        throw invalid()
      return entries
    }
    const page = entries.length + 1
    if (page > maxPhotoPages) throw new PhotoBundleError('too-many-pages')

    const nameEnd = header.indexOf(0)
    const name = field(header, 0, nameEnd < 0 || nameEnd > 100 ? 100 : nameEnd)
    const match = memberPattern.exec(name)
    const sizeField = field(header, 124, 12)
    const checksumField = field(header, 148, 8)
    if (
      !match ||
      Number(match[1]) !== page ||
      !isZero(header.subarray(name.length, 100)) ||
      field(header, 100, 8) !== fixedFields.mode ||
      field(header, 108, 8) !== fixedFields.owner ||
      field(header, 116, 8) !== fixedFields.owner ||
      !/^[0-7]{11}\0$/u.test(sizeField) ||
      field(header, 136, 12) !== fixedFields.mtime ||
      checksumField !== `${checksum(header).toString(8).padStart(6, '0')}\0 ` ||
      header[156] !== 0x30 ||
      !isZero(header.subarray(157, 257)) ||
      field(header, 257, 8) !== 'ustar\u000000' ||
      !isZero(header.subarray(265, block))
    )
      throw invalid(page)

    const memberSize = parseInt(sizeField.slice(0, 11), 8)
    if (memberSize === 0) throw invalid(page)
    if (memberSize > maxPhotoBytes)
      throw new PhotoBundleError('too-large', page)
    const dataEnd = offset + block + memberSize
    const padded = Math.ceil(memberSize / block) * block
    if (offset + block + padded + 2 * block > size) throw invalid(page)
    const padding = padded - memberSize
    if (padding > 0) {
      const tail = await read(dataEnd, padding)
      if (tail.length !== padding || !isZero(tail)) throw invalid(page)
    }
    entries.push({
      offset: offset + block,
      size: memberSize,
      format: formatOfExtension[match[3]!]!,
      rotation: Number(match[2]) as PhotoRotation,
    })
    offset += block + padded
  }
}

/** Whether a file starts like a bundle (a tar file with a first page). */
export function looksLikePhotoBundle(head: Uint8Array) {
  return (
    head.length >= 265 &&
    ascii(head, 257, 8) === 'ustar\u000000' &&
    ascii(head, 0, 6) === 'seite-'
  )
}
