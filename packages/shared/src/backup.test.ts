import { expect, it } from 'vitest'
import { backupSettingsUpdateSchema } from './backup.js'

it('asks for a NAS address or name when the address is invalid', () => {
  const host = backupSettingsUpdateSchema.shape.sftp.unwrap().shape.host
  const result = host.safeParse('sftp://nas')

  expect(result.error?.issues.map(({ message }) => message)).toEqual([
    'Bitte gib die Adresse oder den Namen deines NAS im Heimnetz ein.',
  ])
})

it('asks for the NAS folder with a single message when the SFTP path is empty', () => {
  const path = backupSettingsUpdateSchema.shape.sftp.unwrap().shape.path
  const result = path.safeParse('   ')

  expect(result.error?.issues.map(({ message }) => message)).toEqual([
    'Bitte gib den Ordner auf dem NAS an.',
  ])
})

it('accepts a share name with a dollar sign and an empty SMB path', () => {
  const result = backupSettingsUpdateSchema.parse({
    target: 'smb',
    sftp: null,
    smb: {
      host: 'nas',
      share: '  Sicherung$  ',
      path: '',
      username: 'sicherung',
      allowUnencrypted: false,
    },
  })

  expect(result.smb).toEqual({
    host: 'nas',
    share: 'Sicherung$',
    path: '',
    username: 'sicherung',
    allowUnencrypted: false,
  })
})

it('rejects a leading space for SMB and still accepts it for SFTP', () => {
  const { smb, sftp } = backupSettingsUpdateSchema.shape
  const parsed = smb.unwrap().shape.password.safeParse(' erfunden ')
  expect(parsed.error?.issues.map(({ message }) => message)).toEqual([
    'Das Passwort darf bei der Windows-Freigabe nicht mit einem Leerzeichen beginnen.',
  ])
  expect(sftp.unwrap().shape.password.parse(' erfunden ')).toBe(' erfunden ')
  expect(smb.unwrap().shape.password.parse('erfunden ')).toBe('erfunden ')
})

it.each([
  [
    '../x',
    'Der Name der Freigabe darf nur Buchstaben (A–Z), Ziffern, Leerzeichen, Punkte, Unterstriche, Bindestriche und $ enthalten.',
  ],
  ['', 'Bitte gib den Namen der Freigabe an.'],
])('rejects the SMB share name %j', (value, message) => {
  const share = backupSettingsUpdateSchema.shape.smb.unwrap().shape.share
  const result = share.safeParse(value)

  expect(result.error?.issues.map((issue) => issue.message)).toEqual([message])
})
