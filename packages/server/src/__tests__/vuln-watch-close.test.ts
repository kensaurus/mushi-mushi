/**
 * FILE: vuln-watch-close.test.ts
 * PURPOSE: When may the dependency scan close a known-hole report by itself (R11, lead 2026-12-07)?
 *          Only on positive evidence for every advisory it links: the same package, read this run
 *          from a fully read source, at a version that no longer matches and is at or past the fix.
 *          A partial scan, a package or lockfile that vanished, a runtime pin, or any row still open
 *          (minimatch GHSA-3924-r96c-gp9w, first seen 2026-12-06, next to two holes fixed 12-04)
 *          keeps the report open.
 */
import { describe, expect, it } from 'vitest'
import { advisoryReportClose, scanFixedLabel, type AdvisoryRowFacts, type ScanReadFacts } from '../../supabase/functions/_shared/vuln-watch.ts'

const LOCK = 'package-lock.json'
const k = (src: string, eco: string, name: string) => `${src}\u0000${eco}\u0000${name}`
const row = (over: Partial<AdvisoryRowFacts> = {}): AdvisoryRowFacts => ({
  status: 'fixed', kind: 'package', ecosystem: 'npm', package_name: 'minimatch', installed_version: '9.0.3',
  source_path: LOCK, advisory_id: 'GHSA-f8q6-p94x-37v3', fixed_version: '9.0.7', ...over,
})
const facts = (over: Partial<ScanReadFacts> = {}): ScanReadFacts => ({
  complete: true,
  readSources: new Set([LOCK]),
  versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['11.0.10']]]),
  matched: new Set(),
  ...over,
})

describe('advisoryReportClose', () => {
  it('closes when every linked hole is upgraded past its fix in a full read', () => {
    const rows = [row(), row({ advisory_id: 'GHSA-23c5-xmqv-rm74', fixed_version: '9.0.6' })]
    expect(advisoryReportClose(rows, facts())).toEqual({ close: true, now: [{ name: 'minimatch', version: '11.0.10' }] })
    expect(scanFixedLabel([{ name: 'minimatch', version: '11.0.10' }])).toBe('Fixed outside Mushi Mushi (version now minimatch 11.0.10)')
  })

  it('minimatch: a new hole on the upgraded version keeps the report open', () => {
    const rows = [row(), row({ advisory_id: 'GHSA-23c5-xmqv-rm74' }), row({ status: 'open', installed_version: '11.0.9', advisory_id: 'GHSA-3924-r96c-gp9w', fixed_version: '11.0.10' })]
    expect(advisoryReportClose(rows, facts({ versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['11.0.9']]]) }))).toMatchObject({ close: false })
  })

  it('a partial scan never closes', () => {
    expect(advisoryReportClose([row()], facts({ complete: false }))).toMatchObject({ close: false, why: expect.stringContaining('partial') })
  })

  it('a package or lockfile that vanished is not proof of a fix', () => {
    expect(advisoryReportClose([row()], facts({ versionsIn: new Map() }))).toMatchObject({ close: false })
    expect(advisoryReportClose([row()], facts({ readSources: new Set() }))).toMatchObject({ close: false })
  })

  it('the same version (an advisory withdrawn), a version still matched, or one below the fix keeps it open', () => {
    expect(advisoryReportClose([row({ status: 'withdrawn' })], facts({ versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['9.0.3']]]) }))).toMatchObject({ close: false })
    expect(advisoryReportClose([row()], facts({ matched: new Set([`${k(LOCK, 'npm', 'minimatch')}\u000011.0.10\u0000GHSA-f8q6-p94x-37v3`]) }))).toMatchObject({ close: false })
    expect(advisoryReportClose([row()], facts({ versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['9.0.5']]]) }))).toMatchObject({ close: false })
    // Two copies of the package in one lockfile: both must be past the fix.
    expect(advisoryReportClose([row()], facts({ versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['11.0.10', '9.0.3']]]) }))).toMatchObject({ close: false })
  })

  it('a copy on an older release line with its own fix counts as fixed; one inside that line does not', () => {
    const at = (old: string) => facts({ versionsIn: new Map([[k(LOCK, 'npm', 'minimatch'), ['9.0.7', old]]]), outside: (id, _eco, _name, v) => id === 'GHSA-f8q6-p94x-37v3' && v === '3.1.5' })
    expect(advisoryReportClose([row()], at('3.1.5'))).toEqual({ close: true, now: [{ name: 'minimatch', version: '3.1.5' }, { name: 'minimatch', version: '9.0.7' }] })
    expect(advisoryReportClose([row()], at('3.1.4'))).toMatchObject({ close: false, why: expect.stringContaining('below the fix') })
    // OSV's own answer outranks the ranges.
    expect(advisoryReportClose([row()], { ...at('3.1.5'), matched: new Set([`${k(LOCK, 'npm', 'minimatch')}\u00003.1.5\u0000GHSA-f8q6-p94x-37v3`]) })).toMatchObject({ close: false })
  })

  it('runtime pins are not closed by the scan; dismissed rows are left to the person; no rows, no close', () => {
    expect(advisoryReportClose([row({ kind: 'runtime', ecosystem: 'Bitnami', package_name: 'php' })], facts())).toMatchObject({ close: false })
    expect(advisoryReportClose([row({ status: 'dismissed' })], facts())).toMatchObject({ close: false })
    expect(advisoryReportClose([row(), row({ status: 'dismissed', advisory_id: 'GHSA-x' })], facts())).toMatchObject({ close: true })
    expect(advisoryReportClose([], facts())).toMatchObject({ close: false })
  })
})
