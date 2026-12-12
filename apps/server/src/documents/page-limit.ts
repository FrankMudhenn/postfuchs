import { isNotNull, isNull, ne, or } from 'drizzle-orm'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'

/** A pending letter stays held until its page limit is released. */
export const pageLimitHeldSql =
  "d.ocr_status = 'pending' AND d.held_page_count IS NOT NULL AND d.page_limit_released_at IS NULL"

/** Letters eligible for OCR as far as the page limit is concerned. */
export function canProcessPages(table: {
  ocrStatus: AnySQLiteColumn
  heldPageCount: AnySQLiteColumn
  pageLimitReleasedAt: AnySQLiteColumn
}) {
  return or(
    ne(table.ocrStatus, 'pending'),
    isNull(table.heldPageCount),
    isNotNull(table.pageLimitReleasedAt),
  )
}
