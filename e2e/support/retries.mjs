/**
 * Number of retries for the run: the --retries value, else 1 in the CI, else 0.
 * The seeds only provide data for at most one retry, so only 0 and 1 are valid.
 */
export function parseRetries(value, ci) {
  if (value === undefined || value === '') return ci ? 1 : 0
  if (!/^[01]$/u.test(value))
    throw new Error(
      `Die Anzahl der Wiederholungen muss 0 oder 1 sein (angegeben: ${value}).`,
    )
  return Number(value)
}
