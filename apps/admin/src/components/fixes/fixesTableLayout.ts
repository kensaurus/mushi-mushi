import { TABLE_CELL } from '../../lib/tableLayout'

/** Shared column widths for the fix-attempts table — keep `<colgroup>`,
 *  `<th>`, and row `<td>` in sync under `table-layout: fixed`. */
export const FIXES_TABLE_COL = {
  stripe: 'w-1',
  status: 'w-[12rem]',
  /** No width: the report takes every pixel the others leave. */
  report: '',
  started: 'w-[7rem]',
  /** Fits `Retry fix` or `PR #1435` beside `Hide details`. */
  action: 'w-[12rem]',
} as const

export { TABLE_CELL }

/** Pixel offsets for sticky lead columns (stripe + status + report). */
export const FIXES_STICKY_LEAD = {
  col2Left: '4px',
  col3Left: '12.25rem', /* w-1 + w-[12rem] */
} as const
