import { describe, expect, it } from 'vitest'
import { photoPages } from '@/components/photo-upload'
import {
  droppedKind,
  inspectPhoto,
  pagesProblem,
  photoBundle,
  type PhotoPage,
} from './photos'

// The start of a PNG with an IHDR of 1240 × 1754 pixels.
function png(marker: string) {
  const head = new Uint8Array(33)
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  head.set([0x49, 0x48, 0x44, 0x52], 12)
  new DataView(head.buffer).setUint32(16, 1240)
  new DataView(head.buffer).setUint32(20, 1754)
  return new File([head, marker], `${marker}.png`)
}

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))

describe('photo pages in the browser', () => {
  it('recognises photos by their content, whatever the name says', async () => {
    expect(await inspectPhoto(png('seite'))).toEqual({ format: 'png' })
    const disguised = new File(['%PDF-1.7 kein Foto'], 'urlaub.jpg', {
      type: 'image/jpeg',
    })
    expect(await inspectPhoto(disguised)).toEqual({
      message:
        'Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.',
    })
    const heic = new File(
      [new Uint8Array([0, 0, 0, 24]), 'ftypheic\0\0\0\0mif1heic'],
      'IMG_0001.HEIC',
    )
    expect(await inspectPhoto(heic)).toEqual({
      message:
        'HEIC-Fotos kann PostFuchs noch nicht lesen. Stell die Kamera am Handy auf JPEG um („Kompatibel“ statt „Hohe Effizienz“) oder wähle ein anderes Foto.',
    })
  })

  it('bundles the pages in their order with their rotation, photos unchanged', async () => {
    const pages: PhotoPage[] = [
      { id: '1', file: png('zweite'), format: 'png', rotation: 270 },
      { id: '2', file: png('erste'), format: 'png', rotation: 0 },
    ]
    const bundle = await photoBundle(pages)
    expect(ascii(bundle, 0, 18)).toBe('seite-001-d270.png')
    expect(ascii(bundle, 512 + 33, 6)).toBe('zweite')
    expect(ascii(bundle, 1024, 18)).toBe('seite-002-d000.png')
    expect(ascii(bundle, 1536 + 33, 5)).toBe('erste')
    expect(bundle.length).toBe(3072)
  })

  it('refuses more than 100 MB for one letter before sending', () => {
    // Only the size of the chosen file matters here.
    const sized = (megabytes: number): PhotoPage => ({
      id: String(megabytes),
      file: { size: megabytes * 1024 * 1024 } as File,
      format: 'jpeg',
      rotation: 0,
    })
    // 4 × 24 MB plus the bundle's headers stays below 100 MB …
    expect(pagesProblem([sized(24), sized(24), sized(24), sized(24)])).toBe(
      null,
    )
    // … 4 × 25 MB does not.
    expect(pagesProblem([sized(25), sized(25), sized(25), sized(25)])).toBe(
      'Die Fotos sind zusammen zu groß. Erlaubt sind höchstens 100 MB je Brief.',
    )
  })

  it('checks four photos near the 100 MiB TAR size limit before sending', () => {
    const sized = (size: number, index: number): PhotoPage => ({
      id: String(index),
      file: { size } as File,
      format: 'jpeg',
      rotation: 0,
    })
    const three = [26_213_376, 26_213_376, 26_213_376]
    // Including headers and the end marker, the bundles take 104856576,
    // 104857600 and 104858112 bytes respectively.
    expect(pagesProblem([...three, 26_213_376].map(sized))).toBeNull()
    expect(pagesProblem([...three, 26_214_400].map(sized))).toBeNull()
    expect(
      pagesProblem([26_213_377, 26_213_377, 26_213_377, 26_213_376].map(sized)),
    ).toBe(
      'Die Fotos sind zusammen zu groß. Erlaubt sind höchstens 100 MB je Brief.',
    )
  })

  it('refuses more than 20 pages before sending', () => {
    const page: PhotoPage = {
      id: 'x',
      file: png('s'),
      format: 'png',
      rotation: 0,
    }
    expect(pagesProblem(Array.from({ length: 20 }, () => page))).toBe(null)
    expect(pagesProblem(Array.from({ length: 21 }, () => page))).toBe(
      'Ein Brief darf höchstens 20 Fotos haben.',
    )
  })
})

describe('choosing photos', () => {
  it('names a photo that cannot be read instead of dropping it silently', async () => {
    // Like a picture that is only in the cloud: reading it fails.
    const unreadable = {
      name: 'IMG_0099.jpg',
      size: 1000,
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error('weg')) }),
    } as unknown as File
    await expect(photoPages([unreadable])).resolves.toEqual({
      pages: [],
      problems: ['IMG_0099.jpg: Das Foto konnte nicht gelesen werden.'],
    })
  })
})

describe('files dropped onto the filing page', () => {
  it('are told apart by their content, not their name or type', async () => {
    // A JPEG with an unknown name and no type is a photo …
    const jpeg = new File(
      [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])],
      'scan.dat',
    )
    expect(await droppedKind(jpeg)).toBe('photo')
    // … and a PDF with a wrong name stays a PDF.
    const pdf = new File(['%PDF-1.7\n'], 'brief.png', {
      type: 'application/pdf',
    })
    expect(await droppedKind(pdf)).toBe('pdf')
  })
})
