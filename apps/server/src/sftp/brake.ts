/**
 * Brake against guessing passwords of scanner accounts, with the same limits
 * as the web login: at most 10 failed attempts per user name and address and
 * 50 per address within 15 minutes. Every attempt is counted before the
 * password is checked, so parallel attempts cannot slip through; it is given
 * back only if the password was right. Kept in memory only: a restart starts
 * from zero, like the web login brake.
 */
export const brakeLimits = {
  perName: 10,
  perAddress: 50,
  windowMs: 15 * 60 * 1000,
} as const

type Window = { count: number; resetAt: number }
const maxWindows = 10_000

export class LoginBrake {
  private readonly windows = new Map<string, Window>()

  constructor(private readonly clock: () => number) {}

  private window(key: string, now: number) {
    let window = this.windows.get(key)
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + brakeLimits.windowMs }
      this.windows.set(key, window)
    }
    return window
  }

  private prune(now: number) {
    // Bounded memory: forget windows that have run out, now and then.
    if (now < this.nextPrune && this.windows.size < maxWindows) return
    this.nextPrune = now + 60_000
    for (const [key, window] of this.windows)
      if (window.resetAt <= now) this.windows.delete(key)
    // Still too many (many addresses at once): the oldest go first.
    for (const key of this.windows.keys()) {
      if (this.windows.size < maxWindows) break
      this.windows.delete(key)
    }
  }
  private nextPrune = 0

  /**
   * Counts an attempt. Returns undefined when a limit is already reached
   * (nothing is counted then, and no password may be checked); otherwise a
   * function that gives the attempt back after a successful login.
   */
  attempt(username: string, address: string) {
    const now = this.clock()
    this.prune(now)
    // The address first: a braked address creates no further entries.
    const byAddress = this.window(`a|${address}`, now)
    if (byAddress.count >= brakeLimits.perAddress) return undefined
    const byName = this.window(`n|${address}|${username}`, now)
    if (byName.count >= brakeLimits.perName) return undefined
    byName.count += 1
    byAddress.count += 1
    const counted = { byName, byAddress }
    let returned = false
    return () => {
      if (returned) return
      returned = true
      // Only within the window it was counted in: never a later one's.
      if (counted.byName.resetAt > this.clock())
        counted.byName.count = Math.max(0, counted.byName.count - 1)
      if (counted.byAddress.resetAt > this.clock())
        counted.byAddress.count = Math.max(0, counted.byAddress.count - 1)
    }
  }
}
