import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import { readNasPassword } from '../src/backup/restore-password.js'
import { runRestoreCommand } from '../src/restore.js'

it('rejects a password argument', async () => {
  await expect(
    runRestoreCommand(
      [
        '--smb',
        '//192.0.2.10/Sicherung',
        '--benutzer',
        'sicherung',
        '--liste',
        '--passwort',
        'erfunden',
      ],
      { password: 'erfunden' },
    ),
  ).rejects.toMatchObject({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' })
})

it('rejects a local source and an SMB source in the same command', async () => {
  await expect(
    runRestoreCommand([
      '--quelle',
      '/sicherung',
      '--smb',
      '//192.0.2.10/Sicherung',
      '--benutzer',
      'sicherung',
    ]),
  ).rejects.toThrow('Aufruf: restore.js')
})

it('rejects skipping damaged files over SMB before loading the configuration or connecting', async () => {
  await expect(
    runRestoreCommand(
      [
        '--smb',
        '//192.0.2.10/Sicherung',
        '--benutzer',
        'sicherung',
        '--beschaedigte-auslassen',
      ],
      { env: {}, password: 'erfunden' },
    ),
  ).rejects.toThrow(
    /^Beschädigte Dateien auslassen geht nur mit --quelle: hole dazu den Ordner vom NAS oder häng die Freigabe ein\.$/u,
  )
})

it('rejects a password with a leading space in redirected input', async () => {
  await expect(
    readNasPassword(Readable.from([' erfunden\r\nzweite Zeile\n'])),
  ).rejects.toThrow(
    /^Das Passwort darf bei der Windows-Freigabe nicht mit einem Leerzeichen beginnen\.$/u,
  )
})

it('reads just one line from redirected input and preserves trailing spaces and split UTF-8 characters', async () => {
  const password = await readNasPassword(
    Readable.from([
      Buffer.from([0x66, 0xc3]),
      Buffer.from([0xbc, 0x72, 0x20, 0x0d]),
      Buffer.from('\nzweite Zeile\n'),
    ]),
  )
  expect(password.reveal()).toBe('für ')
})

it('accepts a final line without a newline', async () => {
  const password = await readNasPassword(Readable.from(['erfunden']))
  expect(password.reveal()).toBe('erfunden')
})

it('accepts 256 characters with a Windows line ending', async () => {
  const password = await readNasPassword(
    Readable.from(['ä'.repeat(256) + '\r\n']),
  )
  expect(password.reveal()).toHaveLength(256)
})

it.each([
  ['more than 256 characters', 'a'.repeat(257) + '\n'],
  ['a tab', 'erfun\tden\n'],
  ['a carriage return within the line', 'erfun\rden\n'],
  ['a zero-width control character', 'erfun\u200bden\n'],
])('rejects redirected input with %s', async (_label, input) => {
  await expect(readNasPassword(Readable.from([input]))).rejects.toThrow(
    'Das Passwort darf höchstens 256 Zeichen und keine Steuerzeichen enthalten.',
  )
})

it('reports when redirected input has no line', async () => {
  await expect(readNasPassword(Readable.from([]))).rejects.toThrow(
    'Das Passwort für das NAS fehlt in der Eingabe.',
  )
})
