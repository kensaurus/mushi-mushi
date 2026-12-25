/**
 * "Tags and storage" on Similar bugs (fresh-eyes 2026-11-18): the storage card states its mode once and
 * leaves out the copy-to-AGE rows when AGE is not in use, and a tag's count has a unit.
 */

import { describe, expect, it } from 'vitest'
import { buildBackendRows } from './GraphBackendPanel'
import { usesLabel } from './OntologyPanel'

describe('buildBackendRows', () => {
  const sqlOnly = {
    backend: 'sql_only' as const,
    ageAvailable: false,
    latestAudit: null,
    unsynced: { nodes: 211, edges: 5 },
  }

  it('states the mode once, AGE as optional and neutral, and no sync rows in SQL-only mode', () => {
    const rows = buildBackendRows(sqlOnly)
    expect(rows.map((r) => r.label)).toEqual(['Stored in', 'Apache AGE (optional)'])
    expect(rows[1]).toMatchObject({ value: 'Not installed', tone: 'muted' })
  })

  it('shows copy-to-AGE counts as a warning only when AGE is in use', () => {
    const rows = buildBackendRows({ ...sqlOnly, backend: 'age_dual', ageAvailable: true })
    const items = rows.find((r) => r.label === 'Items not copied to AGE')
    expect(items).toMatchObject({ value: '211', tone: 'warn' })
  })
})

describe('tag counts', () => {
  it('have a unit', () => {
    expect(usesLabel(211)).toBe('211 reports')
    expect(usesLabel(1)).toBe('1 report')
  })
})
