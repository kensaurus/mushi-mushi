/** The Bugs table's column widths, shared by `<colgroup>`, `<th>` and the rows under `table-layout: fixed`. */
export const REPORTS_TABLE_COL = {
  checkbox: 'w-10',
  /** "● Medium", "☐ Setup task". */
  severity: 'w-24',
  /** Auto: takes what the others leave, so every title starts at the same x and is cut at the same one. */
  title: 'w-auto',
  /** Gone where the table is narrower than 42rem: the title needs the room. */
  broke: 'w-40 @max-2xl:hidden',
  /** With a status column beside it, gone under 56rem: the panel says it. */
  brokeBesideStatus: 'w-40 @max-4xl:hidden',
  status: 'w-28',
  age: 'w-20',
  more: 'w-10',
} as const

/** One cell: a hairline above it, and the row's text on one line. */
export const REPORTS_CELL = 'border-t border-rule-subtle px-2 align-middle'
