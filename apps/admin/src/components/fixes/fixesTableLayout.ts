import { TABLE_CELL } from '../../lib/tableLayout'

/** Shared column widths for the fix-attempts table — keep `<colgroup>`,
 *  `<th>`, and row `<td>` in sync under `table-layout: fixed`. */
export const FIXES_TABLE_COL = {
  status: 'w-[12rem]',
  /** No width: the report takes every pixel the others leave. */
  report: '',
  /** Below 1024 px the age stands under the state, so the buttons stay on screen. */
  started: 'w-[7rem] max-lg:w-0',
  /** Fits `Retry fix` or `PR #1435` beside `Hide details`. */
  action: 'w-[12rem]',
} as const

export { TABLE_CELL }

