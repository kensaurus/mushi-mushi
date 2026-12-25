/**
 * The Bugs table's column widths, shared by `<colgroup>`, `<th>` and the rows under `table-layout: fixed`.
 * Each is as wide as its longest usual words and no wider, so the title gets the rest: at least 420 px
 * beside the panel at 1440.
 */
export const REPORTS_TABLE_COL = {
  checkbox: 'w-7.5',
  /** "● Medium", "☐ Setup task". */
  severity: 'w-20',
  title: 'w-auto',
  /** "Stuck, no way forward". Gone where the table is narrower than 42rem: the title needs the room. */
  broke: 'w-40.5 @max-2xl:hidden',
  /** With a status column beside it, gone under 56rem: the panel says it. */
  brokeBesideStatus: 'w-40.5 @max-4xl:hidden',
  status: 'w-27',
  /** "11 months". */
  age: 'w-19',
  /** A thumb's "…" is 44 px wide: in a narrower column it pushed the table past its edge. */
  more: 'w-7 pointer-coarse:w-12',
} as const

/** One cell: a hairline above it, the row's text on one line, the gutter on its left. */
export const REPORTS_CELL = 'border-t border-rule-subtle pl-2 align-middle'
