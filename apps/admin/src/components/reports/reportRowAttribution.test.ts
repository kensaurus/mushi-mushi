import { describe, expect, it } from 'vitest'
import { captureMode, captureRestatesSource, reporterWho, routePathname, sentryIssueIdFromPath, showCaptureChip } from './reportRowAttribution'
import type { ReportRow } from './types'

const row = (reporter_token_hash: string | null) => ({ reporter_token_hash }) as unknown as ReportRow

describe('reports a Mushi job filed itself', () => {
  // A library-modernizer notice read "user · anon·cron:l" in the reports list (2026-10-09).
  it('reads as the job, not as a user', () => {
    const r = row('cron:library-modernizer')
    expect(captureMode(null, r).label).toBe('mushi')
    expect(captureMode(null, r).tooltip).toContain('dependency check (library-modernizer)')
    expect(reporterWho(r).label).toBe('Dependency check')
  })

  // Scorecard 2026-12-02: a dependency-check row's chip read "vuln-watch". An unknown job reads as words.
  it('names a job in words, never by its id', () => {
    expect(reporterWho(row('cron:vuln-watch')).label).toBe('Dependency check')
    expect(reporterWho(row('cron:new-job')).label).toBe('New job')
    const named = { reporter_token_hash: null, reporter_display_name: 'vuln-watch' } as unknown as ReportRow
    expect(reporterWho(named).label).toBe('Dependency check')
  })

  // 22 Sentry reports read "user · User opened the widget" (2026-10-09).
  it('labels a Sentry report as sentry, not a widget user', () => {
    const r = { reporter_token_hash: 'rk1_abc', source: 'sentry' } as unknown as ReportRow
    expect(captureMode(null, r).label).toBe('sentry')
  })

  it('leaves people and SDK reports alone', () => {
    const r = row('rk1_abcdef0123456789')
    expect(captureMode(null, r).label).toBe('user')
    expect(captureMode('captureException', r).label).toBe('server')
    expect(reporterWho(r).label.startsWith('anon·')).toBe(true)
  })

  // Round-3 sweep 2026-11-19: intake names were cut to "anon·cloudw", "anon·site-a".
  // Scorecard 2026-12-02: chips read "vuln-watch", "ux-scorecard", "admin-filed". Plain names; the id in the tooltip.
  it('names an intake in plain words, never cut like a key', () => {
    expect(reporterWho(row('cloudwatch')).label).toBe('CloudWatch alarm')
    expect(reporterWho(row('site-audit')).label).toBe('Site check')
    expect(reporterWho(row('vuln-watch')).label).toBe('Dependency check')
    expect(reporterWho(row('vuln-watch')).tooltip).toContain('(vuln-watch)')
    expect(reporterWho(row('nightly-crawl')).label).toBe('Nightly crawl')
  })
})

describe('routePathname', () => {
  it('drops origin, query and fragment so URL-embedded PII never reaches a chip or link', () => {
    expect(routePathname('https://app.example.com/checkout?email=a@b.co#step2')).toBe('/checkout')
    expect(routePathname('/settings?token=abc')).toBe('/settings')
    expect(routePathname('/orders#latest')).toBe('/orders')
  })

  it('returns null for nothing', () => {
    expect(routePathname(undefined)).toBeNull()
    expect(routePathname('?q=1')).toBeNull()
  })
})

describe('captureRestatesSource', () => {
  // "◆ Sentry" + "sentry" on every Bugs row (R2 sweep 2026-11-18).
  it('drops the chip that only repeats the source tag', () => {
    expect(captureRestatesSource('sentry', 'sentry')).toBe(true)
    expect(captureRestatesSource('user', 'user')).toBe(true)
    expect(captureRestatesSource('mushi', 'check')).toBe(true)
  })

  it('keeps a chip that adds something', () => {
    expect(captureRestatesSource('auto', 'user')).toBe(false)
    expect(captureRestatesSource('server', 'user')).toBe(false)
    expect(captureRestatesSource('shake', 'user')).toBe(false)
    expect(captureRestatesSource('user', 'task')).toBe(false)
  })
})

describe('showCaptureChip', () => {
  // Scorecard 2026-12-02: check findings read "Mushi Mushi check · user".
  it('never calls a check or backlog finding a user report', () => {
    expect(showCaptureChip('user', 'check')).toBe(false)
    expect(showCaptureChip('user', 'backlog')).toBe(false)
    expect(showCaptureChip('user', 'user')).toBe(false)
    expect(showCaptureChip('auto', 'user')).toBe(true)
    expect(showCaptureChip('server', 'check')).toBe(true)
  })
})

// Scorecard 2026-12-02: a Sentry row showed "/issues/7877967514/" as if it were a page of the app.
describe('sentryIssueIdFromPath', () => {
  it('reads a Sentry issue address as an issue id, and leaves app pages alone', () => {
    expect(sentryIssueIdFromPath('/issues/7877967514/')).toBe('7877967514')
    expect(sentryIssueIdFromPath('/organizations/acme/issues/42')).toBe('42')
    expect(sentryIssueIdFromPath('/settings/issues')).toBeNull()
    expect(sentryIssueIdFromPath(null)).toBeNull()
  })
})
