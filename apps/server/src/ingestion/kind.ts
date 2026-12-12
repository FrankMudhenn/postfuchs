import type { FileHandle } from 'node:fs/promises'
import {
  looksLikePhotoBundle,
  PhotoBundleError,
  readPhotoBundle,
  sniffImage,
} from '@postfuchs/shared'
import type { OriginalKind } from './archive.js'
import { inspectPdf } from './pdf.js'

/** Reads up to `length` bytes from the start of a file. */
export async function readHead(file: FileHandle, length: number) {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(
      buffer,
      offset,
      length - offset,
      offset,
    )
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return buffer.subarray(0, offset)
}

async function readTail(file: FileHandle, size: number) {
  const length = Math.min(size, 1024)
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(
      buffer,
      offset,
      length - offset,
      size - length + offset,
    )
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return buffer.subarray(0, offset)
}

const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')

/**
 * Whether a photo has its end marker, like the end of a PDF: a file still
 * being copied is waited for (up to the same limit) instead of archived
 * half. JPEGs with data after the end (e.g. some phone makers' trailers)
 * just wait that long.
 */
const endMarker: Record<
  'jpeg' | 'png' | 'webp',
  (head: Buffer, tail: Buffer, size: number) => boolean
> = {
  jpeg: (_head, tail) =>
    tail.length >= 2 && tail[tail.length - 2] === 0xff && tail.at(-1) === 0xd9,
  png: (_head, tail) => tail.subarray(-12).equals(pngEnd),
  // RIFF gives the size of the rest of the file.
  webp: (head, tail, size) =>
    head.length >= 8 &&
    head.readUInt32LE(4) + 8 <= size &&
    !lastBytesZero(tail),
}

/**
 * A copy that sets the final size first (e.g. over SMB) leaves zeros at the
 * end until the data arrives. No photo ends in sixteen zero bytes.
 */
function lastBytesZero(bytes: Buffer) {
  return bytes.length >= 16 && bytes.subarray(-16).every((byte) => !byte)
}

/**
 * A bundle is complete when its table of contents reads in full (a page
 * header still missing reads as zeros and breaks it) and its last photo has
 * arrived (does not end in zeros).
 */
async function bundleComplete(file: FileHandle, size: number) {
  const read = async (offset: number, length: number) => {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await file.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  }
  let entries
  try {
    entries = await readPhotoBundle(size, read)
  } catch (error) {
    // Too many or too large pages are a finished, but refused bundle; any
    // other damage may still be a copy in progress.
    // A read error (e.g. on a network share) is reported like for a PDF.
    if (!(error instanceof PhotoBundleError)) throw error
    return error.code !== 'invalid'
  }
  const last = entries.at(-1)
  if (!last) return false
  return !lastBytesZero(
    await read(
      last.offset + Math.max(0, last.size - 16),
      Math.min(16, last.size),
    ),
  )
}

/**
 * Recognises a scan or upload by its content, never by its name: an image
 * (#26), a bundle of photos, a PDF, or anything else.
 */
export async function detectOriginal(
  file: FileHandle,
  size: number,
): Promise<{ kind: OriginalKind; hasTrailer: boolean }> {
  const head = await readHead(file, Math.min(size, 1024))
  const image = sniffImage(head)
  if (image) {
    const complete =
      image.format === 'heif' ||
      endMarker[image.format](head, await readTail(file, size), size)
    return { kind: image.format, hasTrailer: complete }
  }
  if (looksLikePhotoBundle(head))
    return { kind: 'photos', hasTrailer: await bundleComplete(file, size) }
  const { pdf, hasTrailer } = await inspectPdf(file, size)
  return { kind: pdf ? 'pdf' : 'other', hasTrailer }
}
