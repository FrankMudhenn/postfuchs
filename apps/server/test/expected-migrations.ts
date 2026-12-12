// Update these expectations by hand when adding a migration. Keep them
// independent of the journal, the SQL files and the migrator.
export const expectedMigrations = {
  count: 50,
  lastTag: '0049_sicherung_nach_wiederherstellung',
  remainingAfter0026: 23,
} as const
