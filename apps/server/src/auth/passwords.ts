import { argon2id, hash, verify } from 'argon2'

// The dummy hash uses the same Argon2id defaults as account passwords.
const dummyHash =
  '$argon2id$v=19$m=65536,t=3,p=4$gPuomuHYK3tMwFijKy2SVA$f1ViYcAOsYqxU37mHzmiB2kktkwg4ltFMdDAgRjcbq4'

export function hashPassword(password: string) {
  return hash(password, { type: argon2id })
}

export function verifyPassword(password: string, passwordHash?: string) {
  return verify(passwordHash ?? dummyHash, password)
}
