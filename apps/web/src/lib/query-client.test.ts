import { onlineManager } from '@tanstack/react-query'
import { expect, it, onTestFinished } from 'vitest'
import { createQueryClient } from './query-client'

it('runs a mutation offline without pausing it when no network mode is given', async () => {
  const client = createQueryClient()
  const cache = client.getMutationCache()
  const pauses: boolean[] = []
  const stop = cache.subscribe((event) => {
    if (event.type === 'updated') pauses.push(event.mutation.state.isPaused)
  })
  onTestFinished(() => {
    stop()
    onlineManager.setOnline(true)
  })
  onlineManager.setOnline(false)
  const mutation = cache.build(client, {
    mutationFn: async () => 'beendet',
  })

  await expect(mutation.execute(undefined)).resolves.toBe('beendet')
  expect(pauses).toEqual([false, false])
  expect(mutation.state.status).toBe('success')
}, 1000)
