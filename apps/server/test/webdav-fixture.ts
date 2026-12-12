import { mkdtemp, readFile, rm } from 'node:fs/promises'
import {
  createServer as createHttpServer,
  type RequestListener,
  type Server,
} from 'node:http'
import {
  createServer as createHttpsServer,
  type ServerOptions,
} from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { v2 as dav } from 'webdav-server'

export const webdavUser = 'postfuchs'
export const webdavPassword = 'WebDAV-Test-1'

type Certificate = 'selbst' | 'anderes' | 'gueltig'

function tlsFixture(name: string) {
  return readFile(
    new URL(`./fixtures/backup-tls/${name}`, import.meta.url),
    'utf8',
  )
}

async function certificateOptions(name: Certificate): Promise<ServerOptions> {
  const [cert, key] = await Promise.all([
    tlsFixture(`${name}.pem`),
    tlsFixture(`${name}-key.pem`),
  ])
  return { cert, key }
}

export async function listenOnLoopback(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return (server.address() as AddressInfo).port
}

export function closeHttpServer(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
    server.closeAllConnections()
  })
}

export async function startWebDavServer(
  certificate?: Certificate,
  { beforeUpload }: { beforeUpload?: () => Promise<void> } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-webdav-'))
  const removeDirectory = () =>
    rm(directory, { recursive: true, force: true, maxRetries: 3 })
  try {
    const users = new dav.SimpleUserManager()
    const user = users.addUser(webdavUser, webdavPassword)
    const privileges = new dav.SimplePathPrivilegeManager()
    privileges.setRights(user, '/', ['all'])
    const webdav = new dav.WebDAVServer({
      rootFileSystem: new dav.PhysicalFileSystem(directory),
      httpAuthentication: new dav.HTTPBasicAuthentication(users),
      requireAuthentification: true,
      privilegeManager: privileges,
      // The library builds absolute hrefs with http even on an HTTPS server.
      respondWithPaths: true,
    })
    const requests: { authorization: boolean }[] = []
    const listener: RequestListener = (request, response) => {
      requests.push({
        authorization: request.headers.authorization !== undefined,
      })
      const execute = () => {
        if (!request.destroyed) webdav.executeRequest(request, response)
      }
      if (request.method === 'PUT' && beforeUpload)
        void beforeUpload().then(execute, () => response.destroy())
      else execute()
    }
    const ca =
      certificate === 'gueltig' ? await tlsFixture('ca.pem') : undefined
    const https = certificate
      ? createHttpsServer(await certificateOptions(certificate), listener)
      : undefined
    const server = https ?? createHttpServer(listener)
    let connections = 0
    server.on('connection', () => connections++)
    const port = await listenOnLoopback(server)
    onTestFinished(async () => {
      await closeHttpServer(server)
      await removeDirectory()
    })
    return {
      port,
      directory,
      ca,
      requests,
      get connections() {
        return connections
      },
      async setCertificate(name: Certificate) {
        if (!https) throw new Error('The fixture has no TLS listener')
        https.setSecureContext(await certificateOptions(name))
      },
    }
  } catch (error) {
    await removeDirectory()
    throw error
  }
}
