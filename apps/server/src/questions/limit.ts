/** Questions the whole instance may send per hour, over all accounts. */
export const questionsPerHour = 60
const hourMs = 60 * 60 * 1000

/**
 * A brake on the cost of questions for the whole instance, kept in memory
 * (a restart starts afresh). `take()` counts a question and says whether it
 * may go; one refused does not count.
 */
export function createInstanceLimit(
  now: () => Date,
  max: number = questionsPerHour,
  windowMs: number = hourMs,
) {
  const taken: number[] = []
  return {
    take(): boolean {
      const time = now().getTime()
      while (taken.length > 0 && taken[0]! <= time - windowMs) taken.shift()
      if (taken.length >= max) return false
      taken.push(time)
      return true
    },
  }
}

export type InstanceLimit = ReturnType<typeof createInstanceLimit>
