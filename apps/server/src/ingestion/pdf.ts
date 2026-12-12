import type { FileHandle } from 'node:fs/promises'

const signature = Buffer.from('%PDF-')
const trailer = Buffer.from('%%EOF')
const boundarySize = 1024

async function readBoundary(
  file: FileHandle,
  buffer: Buffer,
  position: number,
) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(
      buffer,
      offset,
      buffer.length - offset,
      position + offset,
    )
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return buffer.subarray(0, offset)
}

export async function inspectPdf(file: FileHandle, size: number) {
  const buffer = Buffer.alloc(Math.min(boundarySize, size))
  const head = await readBoundary(file, buffer, 0)
  const pdf = head.includes(signature)
  if (!pdf) return { pdf, hasTrailer: false }

  if (size <= boundarySize) {
    return { pdf, hasTrailer: head.includes(trailer) }
  }
  const tail = await readBoundary(file, buffer, size - buffer.length)
  return { pdf, hasTrailer: tail.includes(trailer) }
}
