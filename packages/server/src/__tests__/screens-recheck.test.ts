/**
 * FILE: screens-recheck.test.ts
 * PURPOSE: Screens checks again after a production deploy (opt-in, ADR 0110
 *          amendment): the same kind as the newest check, never a thinner
 *          one; 10 minutes after the deploy; never while a check is open;
 *          at most one a day; named after the deploy it followed.
 */

import { describe, expect, it } from 'vitest'
import { isPhoneCheck, recheckDeployLabel, recheckDetail, recheckDue, recheckKind, recheckSource, type RecheckRun } from '../../supabase/functions/_shared/screens-recheck.ts'

const NOW = new Date('2026-12-04T09:00:00Z')
const run = (over: Partial<RecheckRun> = {}): RecheckRun => ({
  status: 'done',
  started_at: '2026-12-04T07:45:00Z',
  mode: 'cloud',
  platform: 'web',
  capture_source: 'other',
  start_url: 'https://app.example.com',
  device: 'Phone size',
  current_progress: { kind: 'site_check' },
  ...over,
})
const deploy = (at: string) => ({ observed_at: at, observed_version: '1.4.2', observed_commit: 'abcdef1234567' })

describe('which check repeats the newest one', () => {
  it('a website check repeats as a website check at the same size', () => {
    expect(recheckKind(run())).toEqual({ kind: 'site', viewport: 'phone' })
    expect(recheckKind(run({ device: 'Computer size' }))).toEqual({ kind: 'site', viewport: 'desktop' })
  })

  it('signed-in pages on a computer repeat as signed-in pages', () => {
    expect(recheckKind(run({ mode: 'local', capture_source: 'playwright', device: 'Desktop browser 1440x900', current_progress: { kind: 'worker_capture', platform: 'web' } }))).toEqual({ kind: 'signed_in', viewport: 'desktop' })
  })

  it('a folder upload or a phone capture is never replaced by a thinner automatic check, and says why', () => {
    const upload = recheckKind(run({ mode: 'local', start_url: null, current_progress: null }))
    expect(upload.kind).toBeNull()
    expect(upload.kind === null && upload.why).toContain('folder of screenshots')
    const phone = recheckKind(run({ platform: 'android', mode: 'local', start_url: null, current_progress: { kind: 'worker_capture' } }))
    expect(phone.kind === null && phone.why).toContain('phone app')
    expect(recheckKind(null).kind).toBeNull()
  })
})

// The row a live "Check my site" leaves: the capture upload stores it with mode 'local' (glot, 4 Dec).
const liveSite = (over: Partial<RecheckRun> = {}): RecheckRun => run({ mode: 'local', capture_source: 'other', start_url: 'https://kensaur.us/glot-it', device: 'Phone size', current_progress: { kind: 'site_check' }, ...over })
const androidCapture = (over: Partial<RecheckRun> = {}): RecheckRun => run({ mode: 'local', platform: 'android', capture_source: 'adb', start_url: null, device: 'Android 16 emulator', current_progress: { kind: 'worker_capture' }, ...over })

describe('the live rows', () => {
  it('a website check stored with mode local repeats as a website check', () => {
    expect(recheckKind(liveSite())).toEqual({ kind: 'site', viewport: 'phone' })
    expect(recheckKind(liveSite({ device: 'Computer size' }))).toEqual({ kind: 'site', viewport: 'desktop' })
  })

  it('a newer phone capture does not hide the website check the toggle repeats', () => {
    const runs = [androidCapture({ started_at: '2026-12-04T11:26:00Z' }), liveSite()]
    expect(recheckSource(runs)).toBe(runs[1])
    expect(recheckKind(recheckSource(runs))).toEqual({ kind: 'site', viewport: 'phone' })
  })

  it('an unfinished website check is skipped for the newest finished one', () => {
    const runs = [liveSite({ status: 'running', started_at: '2026-12-04T12:00:00Z' }), androidCapture(), liveSite({ started_at: '2026-12-01T00:00:00Z' })]
    expect(recheckSource(runs)).toBe(runs[2])
  })

  it('with only phone checks, the phone check says why; with none, nothing repeats', () => {
    const only = recheckKind(recheckSource([androidCapture()]))
    expect(only.kind).toBeNull()
    expect(only.kind === null && only.why).toContain('phone app')
    expect(recheckSource([])).toBeNull()
  })

  it('a folder of website screenshots stays a folder (no address, no site progress)', () => {
    expect(recheckKind(recheckSource([run({ mode: 'local', start_url: null, current_progress: null, device: 'Desktop browser 1440x900' })])).kind).toBeNull()
  })

  it('tells phone checks from website ones', () => {
    expect(isPhoneCheck(androidCapture())).toBe(true)
    expect(isPhoneCheck(run({ platform: 'ios' }))).toBe(true)
    expect(isPhoneCheck(liveSite())).toBe(false)
    expect(isPhoneCheck(run({ platform: null }))).toBe(false)
  })
})

describe('when a check is due', () => {
  const base = { newestCheckAt: '2026-12-04T07:45:00Z', lastAutoAt: null, checkOpen: false, now: NOW }

  it('after a deploy newer than the newest check, once it is 10 minutes old', () => {
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:30:00Z') })).toMatchObject({ observed_version: '1.4.2' })
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:55:00Z') })).toBeNull()
  })

  it('never for a deploy the newest check already followed, or with no deploy', () => {
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T07:00:00Z') })).toBeNull()
    expect(recheckDue({ ...base, deploy: null })).toBeNull()
  })

  it('never while a check is open, and at most once a day', () => {
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:30:00Z'), checkOpen: true })).toBeNull()
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:30:00Z'), lastAutoAt: '2026-12-03T12:00:00Z' })).toBeNull()
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:30:00Z'), lastAutoAt: '2026-12-03T08:00:00Z' })).not.toBeNull()
  })

  it('a start refused for a deploy is not tried again for that deploy, only for a newer one', () => {
    const d = deploy('2026-12-04T08:30:00Z')
    expect(recheckDue({ ...base, deploy: d, triedAt: '2026-12-04T08:41:00Z' })).toBeNull()
    expect(recheckDue({ ...base, deploy: deploy('2026-12-04T08:45:00Z'), triedAt: '2026-12-04T08:41:00Z' })).not.toBeNull()
  })

  it('checks an app never checked before once it has a deploy', () => {
    expect(recheckDue({ ...base, newestCheckAt: null, deploy: deploy('2026-12-04T08:30:00Z') })).not.toBeNull()
  })
})

describe('the words', () => {
  it('names the deploy by its version, else its commit', () => {
    expect(recheckDeployLabel(deploy('2026-12-04T08:30:00Z'))).toBe('1.4.2')
    expect(recheckDeployLabel({ observed_at: 'x', observed_version: null, observed_commit: 'ABCDEF1234567' })).toBe('commit ABCDEF1')
    expect(recheckDeployLabel({ observed_at: 'x', observed_version: 'a long sentence, not a version', observed_commit: null })).toBe('a deploy')
    expect(recheckDetail(deploy('x'), 'Check my site · viewport 412x915')).toBe('After deploy 1.4.2 · Check my site · viewport 412x915')
  })
})
