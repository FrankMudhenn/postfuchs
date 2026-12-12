import { backupDefaults, type BackupHostKey } from '@postfuchs/shared'
import { and, eq } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { Secret } from '../../config.js'
import type { openDatabase } from '../../database.js'
import { backupSettings } from '../../db/schema.js'
import type { createSecretBox } from '../../settings/secret-box.js'
import {
  describeHostKey,
  fetchHostKey,
  sftpTarget,
  type SftpEndpoint,
} from '../sftp-target.js'
import { BackupError } from '../target.js'
import {
  missingNasSettings,
  validateHomeNetworkHost,
  validateStoredNas,
  type BackupWay,
  type SettingsRow,
} from './way.js'

const passwordPurpose = 'postfuchs-backup-password'
const clearedChangedHostKey = {
  changedHostKeyAlgorithm: null,
  changedHostKeyFingerprint: null,
  changedHostKeySeenAt: null,
}
const clearedAccess = {
  sftpPasswordEncrypted: null,
  hostKey: null,
  hostKeyAlgorithm: null,
  hostKeyFingerprint: null,
  hostKeyConfirmedAt: null,
  hostKeyConfirmedByAccountId: null,
  ...clearedChangedHostKey,
}

type SftpWay = BackupWay & {
  fetchHostKey(): Promise<BackupHostKey>
  confirmHostKey(fingerprint: string, accountId: number): boolean
}

export function createSftpWay(
  options: {
    db: ReturnType<typeof openDatabase>['db']
    logger: FastifyBaseLogger
    hostKeyTimeoutMs?: number
    sftpOperationMs?: number
  },
  context: {
    now: () => Date
    row: () => SettingsRow
    save: (values: Partial<SettingsRow>) => void
    isStopped: () => boolean
    box: ReturnType<typeof createSecretBox>
  },
): SftpWay {
  const { db, logger } = options
  const { now, row, save, isStopped, box } = context
  let pendingKey:
    { endpoint: SftpEndpoint; key: Buffer; at: number } | undefined

  function password(settings: SettingsRow) {
    if (settings.sftpPasswordEncrypted === null) return undefined
    return box.open(passwordPurpose, settings.sftpPasswordEncrypted)
  }

  return {
    kind: 'sftp',
    defaults: {
      sftpHost: null,
      sftpPort: null,
      sftpUsername: null,
      sftpPath: null,
      ...clearedAccess,
    },

    targetId(settings) {
      const { sftpHost: host, sftpPort: port, sftpPath: path } = settings
      return host !== null && port !== null && path !== null
        ? `sftp:${host}:${port}:${path}`
        : null
    },

    target(settings) {
      const {
        sftpHost: host,
        sftpPort: port,
        sftpUsername: username,
        sftpPath: path,
        hostKey,
      } = settings
      if (host === null || port === null || username === null || path === null)
        throw new BackupError('not-configured')
      if (settings.changedHostKeyFingerprint !== null)
        throw new BackupError('host-key-changed')
      if (hostKey === null) throw new BackupError('host-key-unconfirmed')
      const secret = password(settings)
      if (settings.sftpPasswordEncrypted === null)
        throw new BackupError('not-configured')
      if (secret === undefined) throw new BackupError('password-unreadable')
      return sftpTarget({
        host,
        port,
        username,
        path,
        password: secret,
        hostKey: Buffer.from(hostKey, 'base64'),
        operationMs: options.sftpOperationMs,
        onHostKeyChanged: (key) => {
          // Called from inside ssh2: never throw (that would end the process),
          // and never write after the database was closed.
          if (isStopped()) return
          const seen = describeHostKey(key)
          // Only if the confirmed key is still the same one.
          try {
            db.update(backupSettings)
              .set({
                changedHostKeyAlgorithm: seen.algorithm,
                changedHostKeyFingerprint: seen.fingerprint,
                changedHostKeySeenAt: now().toISOString(),
              })
              .where(
                and(
                  eq(backupSettings.id, 1),
                  eq(backupSettings.hostKey, hostKey),
                ),
              )
              .run()
          } catch {
            // The run fails as "host-key-changed" anyway.
          }
          logger.warn({ code: 'BACKUP_HOST_KEY_CHANGED' })
        },
      })
    },

    notice(settings) {
      // Only while backups go to that NAS: after a switch to the folder the
      // key section is hidden, and the notice could never go away.
      if (settings.changedHostKeyFingerprint !== null) return 'host-key-changed'
      if (
        settings.enabled &&
        settings.sftpPasswordEncrypted !== null &&
        password(settings) === undefined
      )
        return 'password-unreadable'
      return undefined
    },

    status(settings) {
      if (settings.sftpHost === null) return { sftp: null }
      return {
        sftp: {
          host: settings.sftpHost,
          port: settings.sftpPort ?? backupDefaults.sftpPort,
          username: settings.sftpUsername ?? '',
          path: settings.sftpPath ?? '',
          passwordSet: settings.sftpPasswordEncrypted !== null,
          hostKey:
            settings.hostKeyFingerprint !== null &&
            settings.hostKeyAlgorithm !== null &&
            settings.hostKeyConfirmedAt !== null
              ? {
                  algorithm: settings.hostKeyAlgorithm,
                  fingerprint: settings.hostKeyFingerprint,
                  confirmedAt: settings.hostKeyConfirmedAt,
                }
              : null,
          changedHostKey:
            settings.changedHostKeyFingerprint !== null &&
            settings.changedHostKeyAlgorithm !== null &&
            settings.changedHostKeySeenAt !== null
              ? {
                  algorithm: settings.changedHostKeyAlgorithm,
                  fingerprint: settings.changedHostKeyFingerprint,
                  seenAt: settings.changedHostKeySeenAt,
                }
              : null,
        },
      }
    },

    validateStoredTarget(settings) {
      validateStoredNas(
        settings.sftpHost,
        settings.sftpPort,
        settings.sftpUsername,
        settings.sftpPath,
      )
    },

    prepareUpdate(update, current) {
      const sftp = update.sftp
      if (sftp === null) {
        if (update.target === 'sftp') missingNasSettings()
        return undefined
      }
      return {
        accessChanged() {
          return (
            sftp.host !== current.sftpHost ||
            sftp.port !== current.sftpPort ||
            sftp.username !== current.sftpUsername ||
            sftp.path !== current.sftpPath ||
            Boolean(sftp.password)
          )
        },
        values() {
          const { host, port, username, path } = sftp
          validateHomeNetworkHost(host)
          // Another device: its key must be confirmed anew.
          const otherDevice =
            host.toLowerCase() !== current.sftpHost?.toLowerCase() ||
            port !== current.sftpPort
          const values = {
            sftpHost: host,
            sftpPort: port,
            sftpUsername: username,
            sftpPath: path,
            // Another device never gets the saved password: it would only
            // need a confirmed key to collect it.
            ...(otherDevice && clearedAccess),
            ...(sftp.password && {
              sftpPasswordEncrypted: box.seal(
                passwordPurpose,
                new Secret(sftp.password),
              ),
            }),
          }
          if (otherDevice) pendingKey = undefined
          return values
        },
      }
    },

    /** Asks the saved NAS for its key, to show it for confirmation. */
    async fetchHostKey() {
      const settings = row()
      if (settings.sftpHost === null || settings.sftpPort === null)
        throw new BackupError('not-configured')
      const endpoint = { host: settings.sftpHost, port: settings.sftpPort }
      const key = await fetchHostKey(endpoint, options.hostKeyTimeoutMs)
      pendingKey = { endpoint, key, at: Date.now() }
      return describeHostKey(key)
    },

    /** Stores the last key only if fingerprint, device and age match. */
    confirmHostKey(fingerprint, accountId) {
      const settings = row()
      const pending = pendingKey
      if (
        !pending ||
        Date.now() - pending.at > 10 * 60_000 ||
        pending.endpoint.host !== settings.sftpHost ||
        pending.endpoint.port !== settings.sftpPort
      )
        return false
      const described = describeHostKey(pending.key)
      if (described.fingerprint !== fingerprint) return false
      save({
        hostKey: pending.key.toString('base64'),
        hostKeyAlgorithm: described.algorithm,
        hostKeyFingerprint: described.fingerprint,
        hostKeyConfirmedAt: now().toISOString(),
        hostKeyConfirmedByAccountId: accountId,
        accessChangedAt: now().toISOString(),
        ...clearedChangedHostKey,
      })
      pendingKey = undefined
      return true
    },
  }
}
