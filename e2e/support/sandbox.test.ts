import { describe, expect, it, vi } from 'vitest'
import { localSocketsWork, sandboxProblem } from './sandbox.mjs'

describe('sandboxProblem', () => {
  it('skips the socket check outside the sandbox', () => {
    const socketsWork = vi.fn(() => false)
    expect(sandboxProblem({ env: {}, socketsWork })).toBeNull()
    expect(socketsWork).not.toHaveBeenCalled()
  })

  it('allows a marked process when local sockets work', () => {
    const socketsWork = vi.fn(() => true)
    expect(
      sandboxProblem({ env: { CODEX_THREAD_ID: 'test' }, socketsWork }),
    ).toBeNull()
    expect(socketsWork).toHaveBeenCalledOnce()
  })

  it('reports the disabled network without probing sockets', () => {
    const socketsWork = vi.fn(() => true)
    expect(
      sandboxProblem({
        env: { CODEX_SANDBOX_NETWORK_DISABLED: '1' },
        socketsWork,
      }),
    ).toContain('sandbox_workspace_write.network_access=true')
    expect(socketsWork).not.toHaveBeenCalled()
  })

  it('probes with the macOS marker alone and ignores empty markers', () => {
    const socketsWork = vi.fn(() => false)
    expect(
      sandboxProblem({ env: { CODEX_SANDBOX: 'seatbelt' }, socketsWork }),
    ).toContain('network_access=true')
    expect(
      sandboxProblem({
        env: { CODEX_SANDBOX_NETWORK_DISABLED: '', CODEX_CI: '' },
        socketsWork,
      }),
    ).toBeNull()
    expect(socketsWork).toHaveBeenCalledOnce()
  })

  it('reports a failed socket check in a marked process', () => {
    expect(
      sandboxProblem({ env: { CODEX_CI: '1' }, socketsWork: () => false }),
    ).toContain(
      'Browser-Tests laufen in der Codex-Sandbox nur mit Netzfreigabe.',
    )
  })
})

it.skipIf(!!process.env.CODEX_SANDBOX_NETWORK_DISABLED)(
  'exchanges data and closes a local connection',
  () => {
    expect(localSocketsWork()).toBe(true)
  },
  20_000,
)
