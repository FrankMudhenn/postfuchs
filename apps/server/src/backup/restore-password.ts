import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { ReadStream } from 'node:tty'
import { smbPasswordSchema } from '@postfuchs/shared'
import { Secret } from '../config.js'
import { RestoreError } from './restore.js'

const invalidPassword =
  'Das Passwort darf höchstens 256 Zeichen und keine Steuerzeichen enthalten.'

export function nasPassword(value: string, schema = smbPasswordSchema) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new RestoreError(parsed.error.issues[0]!.message)
  return new Secret(value)
}

export async function readNasPassword(
  input: Readable | ReadStream = process.stdin,
  schema = smbPasswordSchema,
) {
  const terminal = 'isTTY' in input && input.isTTY ? input : undefined
  const wasRaw = terminal?.isRaw ?? false
  const decoder = new StringDecoder('utf8')
  const characters: string[] = []

  function readChunk(text: string) {
    for (const character of text) {
      if (terminal && character === '\x03')
        throw new RestoreError('Wiederherstellen abgebrochen.')
      if (character === '\n' || (terminal && character === '\r')) {
        if (!terminal && characters.at(-1) === '\r') characters.pop()
        return true
      }
      if (terminal && (character === '\x7f' || character === '\b')) {
        characters.pop()
        continue
      }
      characters.push(character)
      // A Windows line ending can add one more byte before the newline.
      if (characters.length > (terminal || character !== '\r' ? 256 : 257))
        throw new RestoreError(invalidPassword)
    }
    return false
  }

  try {
    if (terminal) {
      terminal.setRawMode(true)
      process.stderr.write('Passwort für das NAS: ')
    }
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      if (readChunk(typeof chunk === 'string' ? chunk : decoder.write(chunk)))
        return nasPassword(characters.join(''), schema)
    }
    readChunk(decoder.end())
    if (characters.length > 0) return nasPassword(characters.join(''), schema)
    throw new RestoreError('Das Passwort für das NAS fehlt in der Eingabe.')
  } finally {
    if (terminal) {
      terminal.setRawMode(wasRaw)
      process.stderr.write('\n')
    }
  }
}
