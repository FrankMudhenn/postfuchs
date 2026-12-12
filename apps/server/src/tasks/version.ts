// The ID distinguishes replacements. Re-analysis can change the date or time
// of an existing task without updating user_changed_at.
export const taskVersionSql = `(t.id || ':' || coalesce(t.user_changed_at, '')
  || ':' || coalesce(t.due_on, '') || ':' || coalesce(t.due_time, ''))`
