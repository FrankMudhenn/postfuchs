import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

const unchangeable = (fileName: string) =>
  `Die Datei „${fileName}“ im Datenordner ist auch für andere Konten lesbar, und PostFuchs kann das nicht ändern. Bitte gib sie dem Konto, unter dem PostFuchs läuft, und setze die Rechte auf „nur dieses Konto“ (chmod 600).`

/** A file in the data folder PostFuchs cannot use; the message explains it. */
export class DataFileError extends Error {}

/**
 * Opens a file of the data folder for reading. It must be the file itself: a
 * symbolic link or anything else (e.g. a folder) stops the start, since
 * PostFuchs cannot tell where the data really lies. Permissions wider than
 * the PostFuchs user (e.g. after a restore) are narrowed and reported.
 * Returns the open descriptor; the caller closes it.
 */
export function openPrivateDataFile(
  path: string,
  fileName: string,
  onPermissionsFixed: (fileName: string) => void,
) {
  let fd: number
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (error) {
    if (hasCode(error, 'ELOOP'))
      throw new DataFileError(
        `Die Datei „${fileName}“ im Datenordner ist ein symbolischer Link. PostFuchs startet so nicht; bitte ersetze den Link durch die Datei selbst.`,
      )
    throw error
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile())
      throw new DataFileError(
        `„${fileName}“ im Datenordner ist keine gewöhnliche Datei. PostFuchs startet so nicht; bitte prüfe den Datenordner.`,
      )
    if ((stat.mode & 0o077) !== 0) {
      // A hard link shares its permissions with its other names. Our own
      // temporary publication link already has private permissions.
      if (stat.nlink !== 1)
        throw new DataFileError(
          `„${fileName}“ im Datenordner hat mehrere Dateinamen (Hardlinks) und zu offene Rechte. Bitte ersetze sie durch eine eigene Datei mit Rechten 0600.`,
        )
      try {
        fchmodSync(fd, 0o600)
      } catch (error) {
        // Not PostFuchs' own file (e.g. restored as another user): it stays
        // readable for others, so PostFuchs does not start with it.
        if (hasCode(error, 'EPERM') || hasCode(error, 'EROFS'))
          throw new DataFileError(unchangeable(fileName))
        throw error
      }
      // Some file systems (e.g. a share with fixed permissions) accept the
      // change without applying it.
      if ((fstatSync(fd).mode & 0o077) !== 0)
        throw new DataFileError(unchangeable(fileName))
      onPermissionsFixed(fileName)
    }
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function readSecretFile(
  path: string,
  fileName: string,
  onPermissionsFixed: (fileName: string) => void,
) {
  const fd = openPrivateDataFile(path, fileName, onPermissionsFixed)
  try {
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * Reads a 32-byte secret from the data folder, creating it on the first start.
 * The file is readable by the PostFuchs user only.
 */
export function loadDataSecret(
  dataDir: string,
  fileName: string,
  invalidMessage: string,
  onPermissionsFixed: (fileName: string) => void = () => undefined,
) {
  const path = join(dataDir, fileName)
  let secret: Buffer
  try {
    secret = readSecretFile(path, fileName, onPermissionsFixed)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    secret = randomBytes(32)
    // Write to a temporary file first and link it into place, so an interrupted
    // first start never leaves a partial secret behind and two starts cannot race.
    const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
    try {
      writeFileSync(temporary, secret, { flag: 'wx', mode: 0o600 })
      linkSync(temporary, path)
    } catch (writeError) {
      if (!hasCode(writeError, 'EEXIST')) throw writeError
      secret = readSecretFile(path, fileName, onPermissionsFixed)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  if (secret.length !== 32) throw new DataFileError(invalidMessage)
  return secret
}

export function loadSessionSecret(
  dataDir: string,
  onPermissionsFixed?: (fileName: string) => void,
) {
  return loadDataSecret(
    dataDir,
    'session-secret',
    'Der Sitzungsschlüssel ist ungültig.',
    onPermissionsFixed,
  )
}
