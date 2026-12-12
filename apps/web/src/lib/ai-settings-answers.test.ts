import type { AiSettings } from '@postfuchs/shared'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import {
  acceptSettings,
  aiSettingsKey,
  isNewerAnswer,
  isUnclear,
  readFailed,
  startSettingsRequest,
} from './ai-settings-answers'

const base: AiSettings = {
  revision: 0,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'claude-opus-5-5',
      defaultModel: 'claude-opus-5-5',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'WXYZ',
      keyRevision: 0,
      keyChanged: null,
    },
    openai: {
      model: 'gpt-6.2-sol',
      defaultModel: 'gpt-6.2-sol',
      keySource: null,
      environmentFallback: false,
      keyHint: null,
      keyRevision: 0,
      keyChanged: null,
    },
  },
}

/**
 * A distinct answer: its place in the server's order and automatic analysis
 * tell them apart. The revision stays: answers are ordered by `served`.
 */
function answer(seq: number, automatic: boolean, boot = 'b1'): AiSettings {
  return {
    ...base,
    served: { boot, seq },
    analysis: { automatic, delayMinutes: 0 },
  }
}

function shownOf(client: QueryClient) {
  const data = client.getQueryData<AiSettings>(aiSettingsKey)
  return data && { ...data.served, automatic: data.analysis.automatic }
}

describe('isNewerAnswer', () => {
  it.each([
    // the same run of the server: its counter alone decides
    [{ boot: 'b5', seq: 6 }, true],
    [{ boot: 'b5', seq: 4 }, false],
    [{ boot: 'b5', seq: 5 }, false],
    // another run cannot be ordered: the answer arriving later is shown
    [{ boot: 'b4', seq: 9 }, true],
    [{ boot: 'b4', seq: 1 }, true],
    [{ boot: 'b6', seq: 1 }, true],
  ])('answer %j against run b5 counter 5: %s', (next, newer) => {
    expect(isNewerAnswer(next, { boot: 'b5', seq: 5 })).toBe(newer)
  })
})

describe('acceptSettings', () => {
  it('takes the first answer into an empty cache', () => {
    const client = new QueryClient()
    const started = startSettingsRequest(client)
    expect(acceptSettings(client, answer(3, false), started)).toEqual({
      accepted: true,
      settings: answer(3, false),
    })
    expect(shownOf(client)).toEqual({ boot: 'b1', seq: 3, automatic: false })
  })

  it('keeps a write answer when a read the server handled before it arrives later', () => {
    const client = new QueryClient()
    acceptSettings(client, answer(4, true), startSettingsRequest(client))
    // A read starts, then the switch to "Aus" goes out.
    const read = startSettingsRequest(client)
    const write = startSettingsRequest(client)
    expect(acceptSettings(client, answer(6, false), write).accepted).toBe(true)
    // The read was handled before the write.
    expect(acceptSettings(client, answer(5, true), read)).toEqual({
      accepted: false,
      settings: answer(6, false),
    })
    expect(shownOf(client)).toEqual({ boot: 'b1', seq: 6, automatic: false })
  })

  it('takes a read handled after the write even when the write answer comes last', () => {
    const client = new QueryClient()
    acceptSettings(client, answer(4, true), startSettingsRequest(client))
    const write = startSettingsRequest(client)
    const read = startSettingsRequest(client)
    // Another tab switched it back on in between.
    expect(acceptSettings(client, answer(7, true), read).accepted).toBe(true)
    expect(acceptSettings(client, answer(5, false), write)).toEqual({
      accepted: false,
      settings: answer(7, true),
    })
    expect(shownOf(client)).toEqual({ boot: 'b1', seq: 7, automatic: true })
  })

  // The hold changes without a write, so the revision does not order it: a
  // read started later but handled earlier must not win.
  it('keeps the answer the server handled last, though another request started later', () => {
    const client = new QueryClient()
    acceptSettings(client, answer(7, true), startSettingsRequest(client))
    const retry = startSettingsRequest(client)
    const read = startSettingsRequest(client)
    const held = { ...answer(8, true), waitingDocuments: 2 }
    const after = { ...answer(9, true), waitingDocuments: 1 }
    expect(acceptSettings(client, held, read).accepted).toBe(true)
    expect(acceptSettings(client, after, retry).accepted).toBe(true)
    expect(
      client.getQueryData<AiSettings>(aiSettingsKey)?.waitingDocuments,
    ).toBe(1)
  })

  // A restart (also for a restored backup) gives the server another name.
  // Which run handled a request later is not known: the answer arriving
  // later is shown, the state is unclear and read again at once.
  it('shows the later answer of another run as unclear and reads again', () => {
    const client = new QueryClient()
    const reads = vi.spyOn(client, 'invalidateQueries')
    acceptSettings(
      client,
      answer(20, false, 'b7'),
      startSettingsRequest(client),
      true,
    )
    const write = startSettingsRequest(client)
    const read = startSettingsRequest(client)
    expect(
      acceptSettings(client, answer(3, true, 'b6'), read, true).accepted,
    ).toBe(true)
    expect(isUnclear(client)).toBe(true)
    // The late write answer of the old run, too, is shown but not trusted.
    expect(
      acceptSettings(client, answer(21, false, 'b7'), write).accepted,
    ).toBe(true)
    expect(shownOf(client)).toEqual({ boot: 'b7', seq: 21, automatic: false })
    expect(isUnclear(client)).toBe(true)
    expect(reads).toHaveBeenCalledWith({
      queryKey: ['ai-settings'],
      exact: true,
    })
    // A read from another run than the shown one never confirms, also
    // when unclear already: it is shown and read again.
    expect(
      acceptSettings(
        client,
        answer(4, true, 'b6'),
        startSettingsRequest(client),
        true,
      ).accepted,
    ).toBe(true)
    expect(isUnclear(client)).toBe(true)
    // A read of the same run, started after it, ends it.
    expect(
      acceptSettings(
        client,
        answer(5, true, 'b6'),
        startSettingsRequest(client),
        true,
      ).accepted,
    ).toBe(true)
    expect(isUnclear(client)).toBe(false)
    expect(shownOf(client)).toEqual({ boot: 'b6', seq: 5, automatic: true })
  })

  it('reads again after a read from another run, once that read is finished', async () => {
    const client = new QueryClient()
    const reads = vi.spyOn(client, 'invalidateQueries')
    acceptSettings(
      client,
      answer(20, false, 'b7'),
      startSettingsRequest(client),
      true,
    )
    acceptSettings(
      client,
      answer(3, true, 'b6'),
      startSettingsRequest(client),
      true,
    )
    expect(reads).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(reads).toHaveBeenCalledWith({
        queryKey: ['ai-settings'],
        exact: true,
      }),
    )
    expect(isUnclear(client)).toBe(true)
  })

  it('orders settings put into the cache without passing here by their place', () => {
    const client = new QueryClient()
    client.setQueryData(aiSettingsKey, answer(9, false))
    expect(
      acceptSettings(client, answer(2, true), startSettingsRequest(client))
        .accepted,
    ).toBe(false)
    expect(
      acceptSettings(client, answer(10, true), startSettingsRequest(client))
        .accepted,
    ).toBe(true)
    expect(shownOf(client)).toEqual({ boot: 'b1', seq: 10, automatic: true })
  })

  it('keeps the order per page: another client counts on its own', () => {
    const one = new QueryClient()
    const other = new QueryClient()
    acceptSettings(one, answer(5, true), startSettingsRequest(one), true)
    readFailed(one)
    const late = startSettingsRequest(one)
    // Many requests on the other page do not move this page's counter.
    for (let index = 0; index < 5; index += 1) {
      readFailed(other)
      acceptSettings(other, answer(8, true), startSettingsRequest(other), true)
    }
    expect(acceptSettings(one, answer(6, false), late, true).accepted).toBe(
      true,
    )
    expect(isUnclear(one)).toBe(false)
    expect(shownOf(one)).toEqual({ boot: 'b1', seq: 6, automatic: false })
  })
})

describe('unclear', () => {
  it('ends only with a read started after the failed read, not with a write answer or an earlier read', () => {
    const client = new QueryClient()
    acceptSettings(client, answer(10, true), startSettingsRequest(client), true)
    const early = startSettingsRequest(client)
    const write = startSettingsRequest(client)
    readFailed(client)
    expect(isUnclear(client)).toBe(true)
    // The write answer is shown, but says nothing about a write without one.
    expect(acceptSettings(client, answer(11, false), write).accepted).toBe(true)
    expect(isUnclear(client)).toBe(true)
    expect(
      acceptSettings(client, answer(12, false), early, true).accepted,
    ).toBe(true)
    expect(isUnclear(client)).toBe(true)
    // A second failure keeps the first as the start.
    const later = startSettingsRequest(client)
    readFailed(client)
    expect(acceptSettings(client, answer(13, true), later, true).accepted).toBe(
      true,
    )
    expect(isUnclear(client)).toBe(false)
  })

  // A write answer or a refusal is shown but never ends "unklar": the page
  // reads again at once instead of waiting for the next regular read.
  it('reads again after a write answer or a refusal while unclear, not otherwise', () => {
    const client = new QueryClient()
    const reads = vi.spyOn(client, 'invalidateQueries')
    acceptSettings(client, answer(10, true), startSettingsRequest(client), true)
    acceptSettings(client, answer(11, false), startSettingsRequest(client))
    expect(reads).not.toHaveBeenCalled()
    readFailed(client)
    acceptSettings(client, answer(12, true), startSettingsRequest(client))
    expect(reads).toHaveBeenCalledTimes(1)
    expect(reads).toHaveBeenLastCalledWith({
      queryKey: ['ai-settings'],
      exact: true,
    })
  })

  it('ends with a later read even when a newer answer is shown already', () => {
    const client = new QueryClient()
    acceptSettings(client, answer(10, true), startSettingsRequest(client), true)
    readFailed(client)
    const read = startSettingsRequest(client)
    const write = startSettingsRequest(client)
    expect(acceptSettings(client, answer(12, false), write).accepted).toBe(true)
    expect(acceptSettings(client, answer(11, true), read, true).accepted).toBe(
      false,
    )
    expect(isUnclear(client)).toBe(false)
    expect(shownOf(client)).toEqual({ boot: 'b1', seq: 12, automatic: false })
  })
})
