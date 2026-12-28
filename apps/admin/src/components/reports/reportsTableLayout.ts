/**
 * The Bugs table's column widths, shared by `<colgroup>`, `<th>` and the rows under `table-layout: fixed`.
 * Each is as wide as its longest usual words and no wider, so the title gets the rest.
 */
export const REPORTS_TABLE_COL = {
  /** "● Medium?", "☐ Setup task". A thumb's box stands beside the shape. */
  severity: 'w-24.5 pointer-coarse:w-32 @max-xl:w-9 pointer-coarse:@max-xl:w-14',
  title: 'w-auto',
  /** "Stuck, no way forward". Gone where the table is narrower than 56rem: the title needs the room. */
  broke: 'w-40.5 @max-4xl:hidden',
  /** The picture and its word, "Fix to review". */
  state: 'w-42 @max-xl:w-19',
  /** "11 months"; beside an open bug "11 mo", and the title has the room. */
  age: 'w-19 @max-2xl:w-14',
  /** A thumb's "…" is 44 px wide: in a narrower column it pushed the table past its edge. */
  more: 'w-7 pointer-coarse:w-12',
} as const

/** Beside an open bug a narrow list keeps the pictures, and their words go to screen readers. */
export const WORDS_WHEN_WIDE = '@max-xl:[&_[data-word]]:sr-only'

/** One cell: a hairline above it, the row's text on one line, the gutter on its left. The severity's block makes the row's height. */
export const REPORTS_CELL = 'border-t border-rule-subtle py-0! pl-2 align-middle'
