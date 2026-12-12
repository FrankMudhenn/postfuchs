import type { Config } from '../../config.js'
import { folderTarget } from '../folder-target.js'
import { BackupError } from '../target.js'
import { BackupSettingsError, type BackupWay } from './way.js'

export function createFolderWay(options: {
  config: Pick<Config, 'archiveDir' | 'dataDir' | 'backupDir'>
  folderOnOtherDrive?: boolean
}): BackupWay {
  function validateFolder() {
    if (options.config.backupDir === undefined)
      throw new BackupSettingsError('backup-folder-missing', {
        settingName: 'POSTFUCHS_BACKUP_DIR',
      })
  }

  return {
    kind: 'ordner',
    targetId: () => 'ordner',

    target() {
      const root = options.config.backupDir
      if (root === undefined) throw new BackupError('not-configured')
      return folderTarget({
        root,
        otherDrivesThan:
          options.folderOnOtherDrive === false
            ? []
            : [options.config.archiveDir, options.config.dataDir],
        requireMount: options.folderOnOtherDrive !== false,
      })
    },

    status() {
      return { folderAvailable: options.config.backupDir !== undefined }
    },

    validateStoredTarget: validateFolder,

    prepareUpdate(update) {
      if (update.target === 'ordner') validateFolder()
      return undefined
    },
  }
}
