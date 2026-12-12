import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { Duplex } from 'node:stream'
import Fastify from 'fastify'
import { Client, type SFTPWrapper } from 'ssh2'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createAccount } from '../src/auth/accounts.js'
import { hashPassword } from '../src/auth/passwords.js'
import { openDatabase } from '../src/database.js'
import { createScannerStore } from '../src/sftp/accounts.js'
import { ScannerActivity } from '../src/sftp/activity.js'
import { loadHostKeys } from '../src/sftp/host-keys.js'
import { createReceiver, type ReceiverLimits } from '../src/sftp/receiver.js'
import { registerScannerRoutes } from '../src/sftp/routes.js'
import { tempEnvironment } from './fixtures.js'

const network = vi.hoisted((): { accept: (socket: Duplex) => void } => ({
  accept: () => {},
}))

vi.mock('node:net', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:net')>()),
  createServer: (_options: unknown, accept: typeof network.accept) => {
    network.accept = accept
    return Object.assign(new EventEmitter(), {
      listen: (_options: unknown, done: () => void) => done(),
      address: () => ({ port: 2222 }),
      listening: true,
      close: (done: () => void) => done(),
    })
  },
}))

// Use the real SSH client, receiver and account store over a pair of connected
// streams. Only the TCP transport is simulated so no addresses or ports have
// to be available on the machine running the tests.
function connect(address: string, password: string) {
  function endpoint(peer: () => Duplex) {
    return new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        // Deliver separate buffers on a later turn, as a TCP socket does.
        const bytes = Buffer.from(chunk as Uint8Array)
        setImmediate(() => {
          peer().push(bytes)
          done()
        })
      },
      final(done) {
        setImmediate(() => {
          peer().push(null)
          done()
        })
      },
      destroy(error, done) {
        peer().destroy()
        done(error)
      },
    })
  }

  const server: Duplex = endpoint(() => socket)
  const socket = endpoint(() => server)
  Object.assign(server, { remoteAddress: address, remoteFamily: 'IPv6' })
  network.accept(server)
  const client = new Client()
  onTestFinished(() => {
    socket.destroy()
  })
  return new Promise<Client>((resolve, reject) => {
    client.once('ready', () => resolve(client))
    let connectionError: Error | undefined
    client.on('error', (error) => {
      connectionError = error
      socket.destroy()
    })
    client.once('close', () =>
      reject(connectionError ?? new Error('Connection closed.')),
    )
    client.connect({
      sock: socket,
      username: 'scanner',
      password,
      readyTimeout: 4000,
    })
  })
}

async function scanner(limits?: Partial<ReceiverLimits>) {
  const { POSTFUCHS_DATA_DIR: dataDir } = tempEnvironment()
  mkdirSync(dataDir)
  const { db, sqlite } = openDatabase(dataDir)
  onTestFinished(() => {
    sqlite.close()
  })
  const store = createScannerStore(db)
  const activity = new ScannerActivity()
  const app = Fastify()
  onTestFinished(() => app.close())
  const password = 'Erfundenes-Scanner-Passwort-77'
  const owner = createAccount(
    db,
    'anna',
    await hashPassword('Erfundenes-Passwort-42'),
  )!
  const account = store.create(
    'scanner',
    await hashPassword(password),
    owner.id,
  )!
  const hostKeys = loadHostKeys(dataDir)
  const receiver = createReceiver({
    host: '::',
    port: 0,
    hostKeys,
    store,
    activity,
    receive: async () => {
      throw new Error('No uploads in these tests.')
    },
    hasRoom: async () => true,
    scanDirectories: { post: '.', privat: '.' },
    logger: app.log,
    limits,
  })
  onTestFinished(() => receiver.stop())
  const port = await receiver.listen()
  registerScannerRoutes(app, {
    store,
    sqlite,
    sessionIsCurrent: () => true,
    activity,
    hostKeys: () => hostKeys,
    legacyAvailable: () => false,
    listeningPort: () => port,
    disconnectAccount: receiver.disconnectAccount,
    legacyFolder: false,
  })
  return { account, app, password, store }
}

function openSftp(client: Client) {
  return new Promise<SFTPWrapper>((resolve, reject) =>
    client.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))),
  )
}

it('counts scanner login failures by IPv6 subnet', async () => {
  const { password, store } = await scanner()
  for (let attempt = 0; attempt < 10; attempt++)
    await expect(
      connect('2001:db8:1:2::1', 'Falsches-Testpasswort-42'),
    ).rejects.toThrow()

  const accepted = await connect('2001:db8:1:2::2', password).then(
    () => true,
    () => false,
  )
  expect(accepted).toBe(false)
  expect(store.list()[0]?.lastAttempt?.result).toBe('blocked')

  await openSftp(await connect('2001:db8:1:3::1', password))
})

it('counts concurrent scanner connections by IPv6 subnet', async () => {
  const { password } = await scanner({ maxConnectionsPerAddress: 1 })
  const first = await openSftp(await connect('2001:db8:1:2::1', password))
  const accepted = await connect('2001:db8:1:2::2', password).then(
    () => true,
    () => false,
  )
  expect(accepted).toBe(false)
  await openSftp(await connect('2001:db8:1:3::1', password))

  expect(await listFolders(first)).toEqual(['post', 'privat'])
})

function listFolders(sftp: SFTPWrapper) {
  return new Promise<string[]>((resolve, reject) =>
    sftp.readdir('/', (error, files) =>
      error ? reject(error) : resolve(files.map(({ filename }) => filename)),
    ),
  )
}

it('ends a running connection when its account is locked', async () => {
  const { account, app, password } = await scanner()
  const address = '2001:db8:1:2::1'
  const client = await connect(address, password)
  const sftp = await openSftp(client)
  expect(await listFolders(sftp)).toEqual(['post', 'privat'])

  const closed = vi.fn()
  client.once('close', closed)
  const response = await app.inject({
    method: 'PUT',
    url: `/api/scanner/accounts/${account.id}`,
    payload: { disabled: true },
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    accounts: [{ id: account.id, disabled: true }],
  })
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
  await expect(connect(address, password)).rejects.toThrow()
})
