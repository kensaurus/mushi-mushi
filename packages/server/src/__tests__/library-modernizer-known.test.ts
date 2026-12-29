/**
 * One upgrade, one report (2026-12-29): each patch release of a new major filed the same upgrade
 * again, also after it was closed with "Not now: to be looked at again on 2027-03-31".
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { moveUpgrade, notBeforeDate, readKnownUpgrades, upgradeLine, upgradeStep, type KnownUpgrade } from '../../supabase/functions/_shared/modernizer-known.ts'

const TODAY = '2026-12-29'
const NOT_NOW = 'Why it was closed: Decided by the lead agent. Planned as one upgrade. Not now: to be looked at again on 2027-03-31.'
const sentry = (latest: string) => ({ name: '@sentry/react', installed: '^10.78.0', latest })
const known = (version: string, reportStatus: string | null, over: Partial<KnownUpgrade> = {}): KnownUpgrade => ({
  id: `f-${version}`, dep_name: '@sentry/react', suggested_version: version, status: 'pending', severity: 'major', notBefore: null,
  report: reportStatus ? { id: `r-${version}`, status: reportStatus, description: 'x', ownText: true } : null,
  ...over,
})

describe('upgradeStep', () => {
  it('proposes what it has never seen', () => {
    expect(upgradeStep(sentry('11.27.0'), [], TODAY)).toEqual({ do: 'propose' })
    expect(upgradeStep(sentry('11.27.0'), [{ ...known('11.27.0', 'triaged'), dep_name: 'three' }], TODAY)).toEqual({ do: 'propose' })
  })

  it('moves the open report to a later release, and leaves it when nothing is new', () => {
    const open = known('11.27.0', 'triaged')
    expect(upgradeStep(sentry('11.29.0'), [open], TODAY)).toEqual({ do: 'move', finding: open })
    expect(upgradeStep(sentry('12.0.0'), [open], TODAY)).toEqual({ do: 'move', finding: open })
    expect(upgradeStep(sentry('11.27.0'), [open], TODAY)).toEqual({ do: 'nothing' })
  })

  it('keeps a "not now" until its date, also when it stands on an earlier duplicate', () => {
    const group = [known('11.28.0', 'dismissed'), known('11.27.0', 'dismissed', { notBefore: '2027-03-31' })]
    expect(upgradeStep(sentry('11.29.0'), group, TODAY)).toEqual({ do: 'nothing' })
    expect(upgradeStep(sentry('11.40.0'), group, '2027-03-30')).toEqual({ do: 'nothing' })
    expect(upgradeStep(sentry('11.40.0'), group, '2027-03-31')).toEqual({ do: 'propose' })
  })

  it('a plain no holds for that major, and the next major is a new question', () => {
    const no = known('11.27.0', 'dismissed')
    expect(upgradeStep(sentry('11.29.0'), [no], TODAY)).toEqual({ do: 'nothing' })
    expect(upgradeStep(sentry('12.0.0'), [no], TODAY)).toEqual({ do: 'propose' })
  })

  it('leaves an upgrade alone while its fix is being written', () => {
    expect(upgradeStep(sentry('11.29.0'), [known('11.27.0', 'fixing')], TODAY)).toEqual({ do: 'nothing' })
  })

  it('moves a small bump that never had a report', () => {
    const quiet = known('11.27.0', null, { severity: 'minor' })
    expect(upgradeStep(sentry('11.29.0'), [quiet], TODAY)).toEqual({ do: 'move', finding: quiet })
  })

  it('counts a 0.x minor as its own line', () => {
    expect([upgradeLine('0.29.1'), upgradeLine('9.2.1'), upgradeLine('latest'), upgradeLine(null)]).toEqual(['0.29', '9', null, null])
  })
})

describe('notBeforeDate', () => {
  it('reads the date of a closing note and nothing else', () => {
    expect(notBeforeDate(NOT_NOW)).toBe('2027-03-31')
    expect(notBeforeDate('Why it was closed: Same upgrade as b22821bb, one minor version later.')).toBeNull()
    expect(notBeforeDate('Not now: to be looked at again on 2027-03-31.')).toBeNull()
    expect(notBeforeDate('Why it was closed: Fixed on 2026-12-01. Not now.')).toBeNull()
    expect(notBeforeDate('Why it was closed: Not now: 2027-99-99')).toBeNull()
  })
})

describe('with the database', () => {
  const P = '10000000-0000-4000-8000-00000000000a'
  const seed = () => makeFakeDb({
    modernization_findings: [
      { id: 'f1', project_id: P, repo_id: 'repo', dep_name: '@sentry/react', current_version: '^10.78.0', suggested_version: '11.27.0', status: 'pending', severity: 'major', related_report_id: 'r1', detected_at: '2026-12-13T00:00:00Z' },
      { id: 'f2', project_id: P, repo_id: 'repo', dep_name: 'capacitor', current_version: '^8.5.2', suggested_version: '9.2.0', status: 'pending', severity: 'major', related_report_id: 'r2', detected_at: '2026-12-13T00:00:00Z' },
      { id: 'f3', project_id: P, repo_id: 'other', dep_name: '@sentry/react', current_version: '^10.78.0', suggested_version: '11.29.0', status: 'pending', severity: 'major', related_report_id: null, detected_at: '2026-12-13T00:00:00Z' },
    ],
    reports: [
      { id: 'r1', project_id: P, status: 'triaged', reporter_token_hash: 'cron:library-modernizer', description: '[Library Modernization] @sentry/react ^10.78.0 \u2192 11.27.0\n\nWhat changed.' },
      { id: 'r2', project_id: P, status: 'dismissed', reporter_token_hash: 'cron:library-modernizer', description: 'x' },
    ],
    report_comments: [
      { id: 1, report_id: 'r2', project_id: P, author_kind: 'admin', body: NOT_NOW },
      { id: 2, report_id: 'r1', project_id: P, author_kind: 'reporter', body: NOT_NOW },
    ],
  })

  it('reads this repo only, with the date the team wrote', async () => {
    const got = await readKnownUpgrades(seed() as never, P, 'repo', ['@sentry/react', 'capacitor'])
    expect(got.map((k) => [k.id, k.report?.status, k.notBefore])).toEqual([['f1', 'triaged', null], ['f2', 'dismissed', '2027-03-31']])
  })

  it('gives the finding and its report the new version, and files nothing', async () => {
    const db = seed()
    const [finding] = await readKnownUpgrades(db as never, P, 'repo', ['@sentry/react'])
    expect(await moveUpgrade(db as never, finding!, sentry('11.29.0'))).toBeNull()
    expect(db.table('modernization_findings').find((f) => f.id === 'f1')).toMatchObject({ suggested_version: '11.29.0' })
    expect(db.table('reports')).toHaveLength(2)
    expect(db.table('reports')[0]!.description).toBe('[Library Modernization] @sentry/react ^10.78.0 \u2192 11.29.0\n\nWhat changed.')
  })

  it('says "major" once the new version leaves 0.x', async () => {
    const db = seed()
    const [finding] = await readKnownUpgrades(db as never, P, 'repo', ['@sentry/react'])
    const to = (latest: string) => ({ name: '@sentry/react', installed: '0.28.0', latest })
    await moveUpgrade(db as never, finding!, to('0.30.0'))
    expect(db.table('reports')[0]!.summary).toBe('Update @sentry/react (may need changes)')
    await moveUpgrade(db as never, finding!, to('1.0.0'))
    expect(db.table('reports')[0]!.summary).toBe('Update @sentry/react (major)')
  })
})
