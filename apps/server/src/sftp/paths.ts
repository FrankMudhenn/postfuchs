import { scannerFolders, type ScannerFolder } from '@postfuchs/shared'

/**
 * The small simulated directory the scanner sees: "/" with exactly the
 * folders "post" and "privat", and "altbestand" when that scan folder is set
 * up (#15). Nothing here ever becomes a path on disk.
 */
export type VirtualPath =
  | { kind: 'root' }
  | { kind: 'folder'; folder: ScannerFolder }
  | { kind: 'file'; folder: ScannerFolder; name: string }

/** Longest file name accepted, in bytes (what file systems allow). */
const maxNameBytes = 255
// Control, format (e.g. bidi overrides), surrogate, private use and line or
// paragraph separator characters, and the replacement character that stands
// for invalid UTF-8.
const forbiddenCharacters = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}�/\\]/u

function isFolder(
  name: string,
  folders: readonly ScannerFolder[],
): name is ScannerFolder {
  return (folders as readonly string[]).includes(name)
}

/**
 * Whether a name the scanner sent may name a file. It is foreign input: it
 * only ever ends up as text to show, but it is still checked strictly.
 */
export function isAcceptableFileName(name: string) {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    Buffer.byteLength(name) <= maxNameBytes &&
    !forbiddenCharacters.test(name)
  )
}

/**
 * Resolves a path the client sent. Relative paths start at "/" (some scanners
 * want the folder without a leading slash). "." components and repeated or
 * trailing slashes are fine; ".." anywhere, backslashes and every path that
 * is not "/", a known folder or a file directly in one are refused.
 */
export function resolveVirtualPath(
  raw: string,
  /** The folders offered; one that is not set up does not exist. */
  folders: readonly ScannerFolder[] = scannerFolders,
): VirtualPath | undefined {
  if (raw.length > 4096 || raw.includes('\0') || raw.includes('\\'))
    return undefined
  const parts: string[] = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return undefined
    parts.push(part)
  }
  if (parts.length === 0) return { kind: 'root' }
  const [folder, name, ...rest] = parts
  if (folder === undefined || !isFolder(folder, folders) || rest.length > 0)
    return undefined
  if (name === undefined) return { kind: 'folder', folder }
  if (!isAcceptableFileName(name)) return undefined
  return { kind: 'file', folder, name }
}

export function virtualPathText(path: VirtualPath) {
  switch (path.kind) {
    case 'root':
      return '/'
    case 'folder':
      return `/${path.folder}`
    case 'file':
      return `/${path.folder}/${path.name}`
  }
}

/** The folder an operation aimed at, for the list of refused operations. */
export function folderOf(
  raw: string,
  folders: readonly ScannerFolder[] = scannerFolders,
): ScannerFolder | '/' | null {
  const resolved = resolveVirtualPath(raw, folders)
  if (!resolved) return null
  return resolved.kind === 'root' ? '/' : resolved.folder
}
