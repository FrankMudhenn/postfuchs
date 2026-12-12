import { photoBundleParts, type PhotoRotation } from '@postfuchs/shared'

/**
 * Invented image files that are only recognised, never decoded: the start of
 * a JPEG (with its frame header giving the size) or a PNG (IHDR), followed by
 * a marker text. Real photos for the real tools come from Pillow in the OCR
 * tests.
 */
export function fakeJpeg(width: number, height: number, marker: string) {
  const frame = Buffer.from([
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ])
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from('ffe000104a46494600010100000100010000', 'hex'),
    frame,
    Buffer.from(marker),
    Buffer.from([0xff, 0xd9]),
  ])
}

export function fakePng(width: number, height: number, marker: string) {
  const header = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(header)
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  // Ends with the IEND chunk like a complete PNG.
  return Buffer.concat([
    header,
    Buffer.from(marker),
    Buffer.from('0000000049454e44ae426082', 'hex'),
  ])
}

/** An invented HEIC file: only its type box. */
export const fakeHeic = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from('ftypheic\0\0\0\0mif1heic'),
])

export function photoBundle(
  pages: { bytes: Buffer; rotation?: PhotoRotation }[],
) {
  return Buffer.concat(
    photoBundleParts(
      pages.map(({ bytes, rotation = 0 }) => ({
        bytes,
        format: bytes[0] === 0x89 ? 'png' : 'jpeg',
        rotation,
      })),
    ),
  )
}
