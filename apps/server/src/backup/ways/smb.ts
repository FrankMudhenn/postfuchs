import { Secret } from '../../config.js'
import type { createSecretBox } from '../../settings/secret-box.js'
import { smbTarget } from '../smb-target.js'
import { BackupError } from '../target.js'
import {
  missingNasSettings,
  validateHomeNetworkHost,
  validateStoredNas,
  type BackupWay,
  type SettingsRow,
} from './way.js'

const passwordPurpose = 'backup-smb-password'

export function createSmbWay(
  options: {
    smbclientPath?: string
    smbPort?: number
    smbOperationMs?: number
  },
  { box }: { box: ReturnType<typeof createSecretBox> },
): BackupWay {
  function password(settings: SettingsRow) {
    if (settings.smbPasswordEncrypted === null) return undefined
    return box.open(passwordPurpose, settings.smbPasswordEncrypted)
  }

  return {
    kind: 'smb',
    defaults: {
      smbHost: null,
      smbShare: null,
      smbPath: null,
      smbUsername: null,
      smbPasswordEncrypted: null,
      smbAllowUnencrypted: false,
    },

    targetId(settings) {
      const { smbHost: host, smbShare: share, smbPath: path } = settings
      return host !== null && share !== null && path !== null
        ? `smb:${host}:${share}:${path}`
        : null
    },

    revokesAccess(current, next) {
      return (
        next.target !== 'smb' ||
        next.smbHost !== current.smbHost ||
        next.smbShare !== current.smbShare ||
        next.smbPath !== current.smbPath ||
        next.smbUsername !== current.smbUsername ||
        next.smbPasswordEncrypted !== current.smbPasswordEncrypted ||
        (current.smbAllowUnencrypted && !next.smbAllowUnencrypted)
      )
    },

    target(settings) {
      const {
        smbHost: host,
        smbShare: share,
        smbPath: path,
        smbUsername: username,
        smbPasswordEncrypted,
        smbAllowUnencrypted,
      } = settings
      if (
        host === null ||
        share === null ||
        path === null ||
        username === null ||
        smbPasswordEncrypted === null
      )
        throw new BackupError('not-configured')
      const secret = password(settings)
      if (secret === undefined) throw new BackupError('password-unreadable')
      return smbTarget({
        host,
        share,
        path,
        username,
        password: secret,
        encryption: smbAllowUnencrypted ? 'allow-unencrypted' : 'required',
        port: options.smbPort,
        smbclientPath: options.smbclientPath,
        operationMs: options.smbOperationMs,
      })
    },

    notice(settings, lastRunError) {
      if (!settings.enabled) return undefined
      if (
        settings.smbPasswordEncrypted !== null &&
        password(settings) === undefined
      )
        return 'password-unreadable'
      if (
        !settings.smbAllowUnencrypted &&
        lastRunError() === 'encryption-unavailable'
      )
        return 'encryption-unavailable'
      return undefined
    },

    status(settings) {
      if (settings.smbHost === null) return { smb: null }
      return {
        smb: {
          host: settings.smbHost,
          share: settings.smbShare ?? '',
          path: settings.smbPath ?? '',
          username: settings.smbUsername ?? '',
          passwordSet: settings.smbPasswordEncrypted !== null,
          allowUnencrypted: settings.smbAllowUnencrypted,
        },
      }
    },

    validateStoredTarget(settings) {
      validateStoredNas(
        settings.smbHost,
        settings.smbShare,
        settings.smbUsername,
        settings.smbPath,
      )
    },

    prepareUpdate(update, current) {
      const smb = update.smb
      if (smb === null) {
        if (update.target === 'smb') missingNasSettings()
        // Consent belongs to this way while it is chosen; another way ends it.
        if (!current.smbAllowUnencrypted) return undefined
        return {
          accessChanged: () => true,
          values: () => ({ smbAllowUnencrypted: false }),
        }
      }
      const { host, share, path, username } = smb
      const otherDevice = host.toLowerCase() !== current.smbHost?.toLowerCase()
      // Consent belongs to the saved device of the way in use and must be
      // given again after a change of either.
      const allowUnencrypted =
        !otherDevice &&
        current.target === 'smb' &&
        update.target === 'smb' &&
        smb.allowUnencrypted
      return {
        accessChanged() {
          return (
            host !== current.smbHost ||
            share !== current.smbShare ||
            path !== current.smbPath ||
            username !== current.smbUsername ||
            allowUnencrypted !== current.smbAllowUnencrypted ||
            Boolean(smb.password)
          )
        },
        values() {
          validateHomeNetworkHost(host)
          return {
            smbHost: host,
            smbShare: share,
            smbPath: path,
            smbUsername: username,
            smbAllowUnencrypted: allowUnencrypted,
            ...(otherDevice && { smbPasswordEncrypted: null }),
            ...(smb.password && {
              smbPasswordEncrypted: box.seal(
                passwordPurpose,
                new Secret(smb.password),
              ),
            }),
          }
        },
      }
    },
  }
}
