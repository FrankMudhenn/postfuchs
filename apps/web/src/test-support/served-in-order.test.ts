import { expect, it } from 'vitest'
import { servedInOrder } from './served-in-order'

// Like the real server, an answer takes its place when the state in it is
// read, not when its request was sent: a request answered later reads a
// later state (#297).
it('gives an answer the place of the moment it is answered, not of its request', async () => {
  const held: ((response: Response) => void)[] = []
  const fetch = servedInOrder((input) =>
    String(input) === '/api/settings/ai?slow'
      ? new Promise<Response>((resolve) => held.push(resolve))
      : Promise.resolve(
          Response.json({ providers: {}, served: { boot: 'b1', seq: 1 } }),
        ),
  )
  const slow = fetch('/api/settings/ai?slow', undefined)
  const fast = await fetch('/api/settings/ai', undefined)
  held[0]!(Response.json({ providers: {}, served: { boot: 'b1', seq: 1 } }))
  const refused = await fetch('/api/settings/ai/hold/retry', undefined)
  expect(await fast.json()).toEqual({
    providers: {},
    served: { boot: 'b1', seq: 2 },
  })
  expect(await (await slow).json()).toEqual({
    providers: {},
    served: { boot: 'b1', seq: 3 },
  })
  expect((await refused.json()) as unknown).toEqual({
    providers: {},
    served: { boot: 'b1', seq: 4 },
  })
})

it('passes other answers unchanged', async () => {
  const fetch = servedInOrder(() =>
    Promise.resolve(Response.json({ served: 'nicht angefasst' })),
  )
  expect(await (await fetch('/api/documents', undefined)).json()).toEqual({
    served: 'nicht angefasst',
  })
})
