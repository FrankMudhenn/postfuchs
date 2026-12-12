import {
  checkPhoto,
  maxPhotoPages,
  maxPhotoUploadBytes,
  photoBundleEndLength,
  photoMemberHeader,
  photoMemberLength,
  sniffImage,
  type PhotoFormat,
  type PhotoProblem,
  type PhotoRotation,
} from '@postfuchs/shared'
import i18n from 'i18next'
import { ApiError } from '@/lib/api'
import { formatLocale } from '@/lib/i18n'

/** One photo chosen as a page of a letter, with the household's rotation. */
export type PhotoPage = {
  id: string
  file: File
  format: PhotoFormat
  rotation: PhotoRotation
}

const photoProblemKeys = {
  'not-image': 'notImage',
  heif: 'heif',
  'too-large': 'tooLarge',
  'too-many-pixels': 'tooManyPixels',
  unreadable: 'unreadable',
} as const satisfies Record<PhotoProblem, string>

/**
 * Checks a chosen file by its content (not its name or the type the browser
 * reports): a supported photo within the limits, or the reason why not.
 */
export async function inspectPhoto(
  file: File,
): Promise<{ format: PhotoFormat } | { message: string }> {
  const result = await checkPhoto(
    async (offset, length) =>
      new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
    file.size,
  )
  return 'problem' in result
    ? {
        message: i18n.t(
          `inbox:photos.problems.${photoProblemKeys[result.problem]}`,
        ),
      }
    : result
}

/** Why the pages cannot go out as one letter, if anything. */
export function pagesProblem(pages: readonly PhotoPage[]) {
  if (pages.length > maxPhotoPages)
    return i18n.t('inbox:photos.pageLimit', {
      limit: maxPhotoPages,
      locale: formatLocale(),
    })
  if (bundleLength(pages) > maxPhotoUploadBytes)
    return i18n.t('inbox:photos.sizeLimit')
  return null
}

function bundleLength(pages: readonly PhotoPage[]) {
  return pages.reduce(
    (size, page) => size + photoMemberLength(page.file.size),
    photoBundleEndLength,
  )
}

export function turnedRight(rotation: PhotoRotation): PhotoRotation {
  return ((rotation + 90) % 360) as PhotoRotation
}

/**
 * The pages as one bundle in their order; the photos stay unchanged. Each
 * photo is read straight into its place, so a phone needs little more
 * memory than the bundle itself. Sent as bytes rather than a Blob, so the
 * request body is the bundle itself.
 */
export async function photoBundle(pages: readonly PhotoPage[]) {
  const bundle = new Uint8Array(bundleLength(pages))
  let offset = 0
  for (const [index, page] of pages.entries()) {
    bundle.set(
      photoMemberHeader(index + 1, page.rotation, page.format, page.file.size),
      offset,
    )
    const bytes = new Uint8Array(await page.file.arrayBuffer())
    // A file changed since it was chosen would no longer fit its header.
    if (bytes.length !== page.file.size)
      throw new ApiError(
        0,
        i18n.t('inbox:photos.changedPhoto', {
          page: index + 1,
          locale: formatLocale(),
        }),
      )
    bundle.set(bytes, offset + 512)
    offset += photoMemberLength(page.file.size)
  }
  return bundle
}

/**
 * Whether a file dropped onto the filing page is a photo or meant as a PDF,
 * by its content; only if it cannot be read, by its type and name.
 */
export async function droppedKind(file: File): Promise<'photo' | 'pdf'> {
  try {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
    if (sniffImage(head)) return 'photo'
    if (new TextDecoder('latin1').decode(head).includes('%PDF-')) return 'pdf'
  } catch {
    // Unreadable: decided by type and name below.
  }
  return file.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|hei[cf])$/iu.test(file.name)
    ? 'photo'
    : 'pdf'
}
