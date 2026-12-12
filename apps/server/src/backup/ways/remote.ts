import {
  backupDefaults,
  type BackupCertificate,
  type BackupCertificateWay,
  type BackupRemoteStatus,
} from '@postfuchs/shared'
import { and, eq } from 'drizzle-orm'
import { Secret } from '../../config.js'
import { backupSettings } from '../../db/schema.js'
import type { createSecretBox } from '../../settings/secret-box.js'
import { fetchFtpCertificate, ftpTarget } from '../ftp-target.js'
import type { BackupServiceOptions } from '../service.js'
import { BackupError } from '../target.js'
import { fetchWebdavCertificate, webdavTarget } from '../webdav-target.js'
import {
  missingNasSettings,
  validateHomeNetworkHost,
  validateStoredNas,
  type BackupWay,
  type SettingsRow,
} from './way.js'

type RemoteWay = BackupWay & {
  fetchCertificate(): Promise<BackupCertificate>
  confirmCertificate(fingerprint: string, accountId: number): boolean
}

export function createRemoteWay(
  kind: BackupCertificateWay,
  options: Pick<
    BackupServiceOptions,
    | 'db'
    | 'logger'
    | 'webdavOperationMs'
    | 'ftpOperationMs'
    | 'certificateTimeoutMs'
    | 'certificateAuthorities'
  >,
  context: {
    now: () => Date
    row: () => SettingsRow
    save: (values: Partial<SettingsRow>) => void
    isStopped: () => boolean
    box: ReturnType<typeof createSecretBox>
  },
): RemoteWay {
  const { db, logger, certificateAuthorities: ca } = options
  const { now, row, save, isStopped, box } = context
  const { buildTarget, fetchCertificate, operationMs } =
    kind === 'webdav'
      ? {
          buildTarget: webdavTarget,
          fetchCertificate: fetchWebdavCertificate,
          operationMs: options.webdavOperationMs,
        }
      : {
          buildTarget: ftpTarget,
          fetchCertificate: fetchFtpCertificate,
          operationMs: options.ftpOperationMs,
        }
  const hostKey = `${kind}Host` as const
  const portKey = `${kind}Port` as const
  const encryptionKey = `${kind}Encryption` as const
  const pathKey = `${kind}Path` as const
  const usernameKey = `${kind}Username` as const
  const passwordKey = `${kind}PasswordEncrypted` as const
  const allowKey = `${kind}AllowUnencrypted` as const
  const fingerprintKey = `${kind}CertificateFingerprint` as const
  const confirmedAtKey = `${kind}CertificateConfirmedAt` as const
  const confirmedByKey = `${kind}CertificateConfirmedByAccountId` as const
  const changedFingerprintKey = `${kind}ChangedCertificateFingerprint` as const
  const seenAtKey = `${kind}ChangedCertificateSeenAt` as const
  const passwordPurpose = `backup-${kind}-password`
  const clearedChange = { [changedFingerprintKey]: null, [seenAtKey]: null }
  const clearedTrust = {
    [fingerprintKey]: null,
    [confirmedAtKey]: null,
    [confirmedByKey]: null,
    ...clearedChange,
  }
  const accessKeys = [
    hostKey,
    portKey,
    encryptionKey,
    pathKey,
    usernameKey,
    passwordKey,
    fingerprintKey,
  ] as const
  let endpointVersion = 0
  let pending:
    | { certificate: BackupCertificate; host: string; port: number; at: number }
    | undefined

  function password(settings: SettingsRow) {
    const encrypted = settings[passwordKey]
    return encrypted === null ? undefined : box.open(passwordPurpose, encrypted)
  }

  return {
    kind,
    defaults: {
      [hostKey]: null,
      [portKey]: null,
      [encryptionKey]: null,
      [pathKey]: null,
      [usernameKey]: null,
      [passwordKey]: null,
      [allowKey]: false,
      ...clearedTrust,
    },

    targetId(settings) {
      const {
        [hostKey]: host,
        [portKey]: port,
        [encryptionKey]: encryption,
        [pathKey]: path,
        [usernameKey]: username,
      } = settings
      if (
        host === null ||
        port === null ||
        encryption === null ||
        path === null
      )
        return null
      const id = `${kind}:${host}:${port}:${encryption}:${path}`
      // An FTP path can start in the login folder, which depends on the user.
      return kind === 'ftp' ? `${id}:${username ?? ''}` : id
    },

    target(settings) {
      const {
        [hostKey]: host,
        [portKey]: port,
        [encryptionKey]: encryption,
        [pathKey]: path,
        [usernameKey]: username,
        [fingerprintKey]: pinned,
      } = settings
      if (
        host === null ||
        port === null ||
        encryption === null ||
        path === null ||
        username === null ||
        settings[passwordKey] === null
      )
        throw new BackupError('not-configured')
      if (encryption === 'none' && !settings[allowKey])
        throw new BackupError('unencrypted-not-allowed')
      if (settings[changedFingerprintKey] !== null)
        throw new BackupError('certificate-changed')
      const secret = password(settings)
      if (secret === undefined) throw new BackupError('password-unreadable')
      return buildTarget({
        host,
        port,
        encryption,
        path,
        username,
        password: secret,
        operationMs,
        trust: {
          pinned,
          ca,
          onChanged(fingerprint) {
            if (isStopped() || pinned === null) return
            try {
              const result = db
                .update(backupSettings)
                .set({
                  [changedFingerprintKey]: fingerprint,
                  [seenAtKey]: now().toISOString(),
                })
                .where(
                  and(
                    eq(backupSettings.id, 1),
                    eq(backupSettings[fingerprintKey], pinned),
                    eq(backupSettings[hostKey], host),
                    eq(backupSettings[portKey], port),
                    eq(backupSettings[encryptionKey], encryption),
                  ),
                )
                .run()
              if (result.changes)
                logger.warn({ code: 'BACKUP_CERTIFICATE_CHANGED' })
            } catch {
              // The connection fails as "certificate-changed" anyway.
            }
          },
        },
      })
    },

    revokesAccess(current, next) {
      return (
        next.target !== kind ||
        accessKeys.some((key) => current[key] !== next[key]) ||
        (current[allowKey] && !next[allowKey])
      )
    },

    notice(settings, lastRunError) {
      if (settings[changedFingerprintKey] !== null) return 'certificate-changed'
      if (!settings.enabled) return undefined
      if (settings[passwordKey] !== null && password(settings) === undefined)
        return 'password-unreadable'
      if (lastRunError() === 'certificate-unconfirmed')
        return 'certificate-unconfirmed'
      return undefined
    },

    status(settings) {
      const host = settings[hostKey]
      if (host === null) return { [kind]: null }
      const encryption = settings[encryptionKey] ?? 'tls'
      const fingerprint = settings[fingerprintKey]
      const confirmedAt = settings[confirmedAtKey]
      const changed = settings[changedFingerprintKey]
      const seenAt = settings[seenAtKey]
      const status: BackupRemoteStatus = {
        host,
        port:
          settings[portKey] ??
          (kind === 'webdav'
            ? backupDefaults.webdavPort[encryption]
            : backupDefaults.ftpPort),
        encryption,
        path: settings[pathKey] ?? '',
        username: settings[usernameKey] ?? '',
        passwordSet: settings[passwordKey] !== null,
        allowUnencrypted: settings[allowKey],
        certificate:
          fingerprint && confirmedAt ? { fingerprint, confirmedAt } : null,
        changedCertificate:
          changed && seenAt ? { fingerprint: changed, seenAt } : null,
      }
      return { [kind]: status }
    },

    validateStoredTarget(settings) {
      validateStoredNas(
        settings[hostKey],
        settings[portKey],
        settings[encryptionKey],
        settings[pathKey],
        settings[usernameKey],
      )
    },

    prepareUpdate(update, current) {
      const remote = update[kind]
      if (!remote) {
        if (update.target === kind) missingNasSettings()
        // Consent belongs to this way while it is chosen; another way ends it.
        if (!current[allowKey]) return undefined
        return {
          accessChanged: () => true,
          values: () => ({ [allowKey]: false }),
        }
      }
      const { host, port, encryption, path, username } = remote
      const otherDevice = host.toLowerCase() !== current[hostKey]?.toLowerCase()
      const otherWay =
        otherDevice ||
        port !== current[portKey] ||
        encryption !== current[encryptionKey]
      const allowUnencrypted =
        !otherWay &&
        current.target === kind &&
        update.target === kind &&
        encryption === 'none' &&
        remote.allowUnencrypted
      return {
        accessChanged() {
          return (
            otherWay ||
            host !== current[hostKey] ||
            path !== current[pathKey] ||
            username !== current[usernameKey] ||
            allowUnencrypted !== current[allowKey] ||
            Boolean(remote.password)
          )
        },
        values() {
          validateHomeNetworkHost(host)
          return {
            [hostKey]: host,
            [portKey]: port,
            [encryptionKey]: encryption,
            [pathKey]: path,
            [usernameKey]: username,
            [allowKey]: allowUnencrypted,
            ...(otherWay && clearedTrust),
            ...(otherDevice && { [passwordKey]: null }),
            ...(remote.password && {
              [passwordKey]: box.seal(
                passwordPurpose,
                new Secret(remote.password),
              ),
            }),
          }
        },
        saved() {
          if (!otherWay) return
          endpointVersion += 1
          pending = undefined
        },
      }
    },

    async fetchCertificate() {
      const {
        [hostKey]: host,
        [portKey]: port,
        [encryptionKey]: encryption,
      } = row()
      if (host === null || port === null || encryption !== 'tls')
        throw new BackupError('not-configured')
      const version = endpointVersion
      const certificate = await fetchCertificate({
        host,
        port,
        ca,
        timeoutMs: options.certificateTimeoutMs,
      })
      if (version === endpointVersion && !isStopped())
        pending = { certificate, host, port, at: performance.now() }
      return certificate
    },

    confirmCertificate(fingerprint, accountId) {
      if (isStopped() || !pending) return false
      const settings = row()
      const { host, port, certificate, at } = pending
      if (
        performance.now() - at >= 10 * 60_000 ||
        host.toLowerCase() !== settings[hostKey]?.toLowerCase() ||
        port !== settings[portKey] ||
        settings[encryptionKey] !== 'tls' ||
        certificate.fingerprint !== fingerprint
      )
        return false
      const confirmedAt = now().toISOString()
      save({
        ...clearedTrust,
        ...(!certificate.trusted && {
          [fingerprintKey]: fingerprint,
          [confirmedAtKey]: confirmedAt,
          [confirmedByKey]: accountId,
        }),
        accessChangedAt: confirmedAt,
      })
      pending = undefined
      return true
    },
  }
}
