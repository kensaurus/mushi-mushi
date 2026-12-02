import { describe, expect, it } from 'vitest'
import { canonicalSoc2Control, latestEvidenceByControl } from './soc2Controls'

const row = (control: string, generated_at: string, status = 'pass') => ({ project_id: 'p1', control, generated_at, status })

describe('SOC 2 evidence relabel (2026-12-02), mapped at read time', () => {
  it('maps the old ids onto the new ones and leaves the rest alone', () => {
    expect(['CC6.7', 'CC8.1', 'A1.2', 'CC6.1', 'CC7.2'].map(canonicalSoc2Control)).toEqual(['C1.2', 'P5.1', 'INTEGRATIONS', 'CC6.1', 'CC7.2'])
  })

  it('groups an old row and a new row under one control and keeps the newest', () => {
    const latest = latestEvidenceByControl([
      row('CC6.7', '2026-12-01T04:30:00Z', 'warn'),
      row('C1.2', '2026-12-02T04:30:00Z', 'pass'),
      row('A1.2', '2026-12-01T04:30:00Z', 'fail'),
    ])
    expect(latest).toHaveLength(2)
    expect(latest.find((r) => r.control === 'C1.2')).toMatchObject({ status: 'pass', generated_at: '2026-12-02T04:30:00Z' })
    // Only an old row so far: it still shows, under its new id.
    expect(latest.find((r) => r.control === 'INTEGRATIONS')).toMatchObject({ status: 'fail' })
  })
})
