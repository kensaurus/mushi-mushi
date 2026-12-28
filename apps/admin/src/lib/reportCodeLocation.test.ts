/**
 * FILE: apps/admin/src/lib/reportCodeLocation.test.ts
 * PURPOSE: reportHasCodeLocation (BL-061). The fixtures are shortened copies
 *          of the 8 reports dispatched on 2026-10-16: 6 were refused by the
 *          review gate (no code to change), 2 opened a PR.
 */

import { describe, expect, it } from 'vitest'
import { parseStackFrames, reportHasCodeLocation } from './reportCodeLocation'
import type { ReportDetail } from '../components/report-detail/types'

function report(overrides: Partial<ReportDetail> = {}): ReportDetail {
  return {
    console_logs: null,
    network_logs: null,
    component: null,
    stage1_classification: null,
    stage2_analysis: null,
    custom_metadata: null,
    ...overrides,
  } as ReportDetail
}

const sentryLog = (stack: string) => [{ level: 'error', message: 'x', timestamp: 1, stack }]

describe('reportHasCodeLocation: no location', () => {
  it('a date is not a folder', () => {
    expect(reportHasCodeLocation(report({ component: 'Broke on 11/28/2026 after the release' }))).toBe(false)
  })

  it('a one-slash route name in prose is still false', () => {
    expect(reportHasCodeLocation(report({ component: 'app/words page header' }))).toBe(false)
  })

  it('a web-vital report (Poor FCP, nothing captured) is false', () => {
    expect(
      reportHasCodeLocation(
        report({
          title: 'Poor First Contentful Paint (FCP) of 8224.0ms on /practice page',
          description: 'Poor FCP: 8224.0 on /practice (captured by Sentry — no user description)',
          custom_metadata: { sentryFrames: [] },
        }),
      ),
    ).toBe(false)
  })

  it('a web vital whose component names only a bare file is false', () => {
    expect(
      reportHasCodeLocation(
        report({
          description: 'Poor FCP: 8260.0 on /words',
          component: 'app/words WordsContent / getWordsContentLoadingView / loading.tsx',
          custom_metadata: { sentryFrames: [] },
        }),
      ),
    ).toBe(false)
  })

  it('a message-only stack (iOS watchdog) is false', () => {
    expect(
      reportHasCodeLocation(
        report({ console_logs: sentryLog('WatchdogTermination: The OS watchdog terminated your app.') }),
      ),
    ).toBe(false)
  })

  it('a native segfault with "(?)" frames and a prose component is false', () => {
    expect(
      reportHasCodeLocation(
        report({
          console_logs: sentryLog('SIGSEGV: Segfault\n  at facebook::react::Props::initializeDynamicProps (?)\n  at <anonymous> (?)'),
          component: 'React Native Fabric renderer (Props::initializeDynamicProps) - root layout',
          custom_metadata: { sentryFrames: [] },
        }),
      ),
    ).toBe(false)
  })

  it('an Android crash with only framework frames is false', () => {
    const stack = [
      'CppException: Trying to resolve view with tag 430 which doesn\'t exist',
      '\tat com.facebook.react.fabric.FabricUIManager.resolveView(r8-map-id-e86b:14)',
      '\tat android.view.Choreographer.doFrame(Choreographer.java:1429)',
      '    at anonymous (:1:539)',
      '  at run (Choreographer.java:2086)',
    ].join('\n')
    expect(reportHasCodeLocation(report({ console_logs: sentryLog(stack), custom_metadata: { sentryFrames: [] } }))).toBe(false)
  })

  it('a stack of only dependency frames is false', () => {
    expect(
      reportHasCodeLocation(report({ console_logs: sentryLog('Error: x\n    at f (https://app.dev/node_modules/react/index.js:1:2)') })),
    ).toBe(false)
  })

  it('an info-level stack and a 200 request are false', () => {
    expect(
      reportHasCodeLocation(
        report({
          console_logs: [{ level: 'info', message: 'x', timestamp: 1, stack: 'Error\n    at f (src/a.ts:1:2)' }],
          network_logs: [{ method: 'GET', url: '/a', status: 200, duration: 1, timestamp: 1 }],
        }),
      ),
    ).toBe(false)
  })
})

describe('reportHasCodeLocation: has a location', () => {
  it('a console error with a first-party stack frame is true', () => {
    expect(
      reportHasCodeLocation(
        report({
          console_logs: [
            { level: 'error', message: 'TypeError', timestamp: 1, stack: 'TypeError: x is undefined\n    at Checkout (https://app.dev/src/checkout.tsx:42:7)' },
          ],
        }),
      ),
    ).toBe(true)
  })

  it('a Safari/Firefox-style stack with a first-party frame is true', () => {
    const stack = 'TypeError: undefined is not an object\nrender@https://app.dev/assets/index-3f2a.js:12:340\nglobal code@https://app.dev/assets/index-3f2a.js:1:1'
    expect(reportHasCodeLocation(report({ console_logs: [{ level: 'error', message: 'x', timestamp: 1, stack }] }))).toBe(true)
  })

  it('a Safari-style stack of only dependency frames is false', () => {
    const stack = 'Error\nf@https://app.dev/node_modules/react-dom/index.js:1:2'
    expect(reportHasCodeLocation(report({ console_logs: [{ level: 'error', message: 'x', timestamp: 1, stack }] }))).toBe(false)
  })

  it('a console warn with a stack frame is true', () => {
    expect(
      reportHasCodeLocation(report({ console_logs: [{ level: 'warn', message: 'w', timestamp: 1, stack: 'w\n    at src/a.ts:1:2' }] })),
    ).toBe(true)
  })

  it('a Sentry in-app frame is true, even when the stored stack has no columns', () => {
    expect(
      reportHasCodeLocation(
        report({
          console_logs: sentryLog('TypeError: x\n  at render (app:///src/screens/Home.tsx:12)'),
          custom_metadata: { sentryFrames: ['src/screens/Home.tsx'] },
        }),
      ),
    ).toBe(true)
  })

  it('a classifier component naming a source file is true (Poor INP that got a PR)', () => {
    expect(
      reportHasCodeLocation(
        report({
          description: 'Poor INP: 432.0 on /chat',
          component: 'Chat page / ChatInput (features/chat/components/chat-input.tsx)',
        }),
      ),
    ).toBe(true)
  })

  it('a Stage-2 component naming a file is true', () => {
    expect(reportHasCodeLocation(report({ stage2_analysis: { component: 'src/lib/cart.ts' } }))).toBe(true)
  })

  it('a failed request is true, by status or by error', () => {
    expect(
      reportHasCodeLocation(report({ network_logs: [{ method: 'POST', url: '/api/pay', status: 500, duration: 1, timestamp: 1 }] })),
    ).toBe(true)
    expect(
      reportHasCodeLocation(
        report({ network_logs: [{ method: 'GET', url: '/a', status: 0, duration: 1, timestamp: 1, error: 'Failed to fetch' }] }),
      ),
    ).toBe(true)
  })
})

describe('parseStackFrames', () => {
  it('reads both V8 frame forms and skips dependency frames', () => {
    const frames = parseStackFrames(
      'Error\n    at Foo (src/foo.ts:10:5)\n    at src/bar.ts:3:1\n    at x (node_modules/y/z.js:1:1)',
    )
    expect(frames.map((f) => `${f.fn ?? ''}|${f.file}:${f.line}:${f.col}`)).toEqual(['Foo|src/foo.ts:10:5', '|src/bar.ts:3:1'])
  })
})

describe('reportHasCodeLocation: a named folder (journey walk 2026-11-28)', () => {
  it('a folder three levels deep counts, so the page never says "Likely in <folder>" beside "no file to change"', () => {
    expect(reportHasCodeLocation(report({ component: 'supabase/functions/htttg-delete-account' }))).toBe(true)
    expect(reportHasCodeLocation(report({ stage1_classification: { component: 'The `apps/mobile/screens` folder' } as ReportDetail['stage1_classification'] }))).toBe(true)
  })
})

// Live walk 2026-12-01 (W14): "no stack trace or file to change" showed on reports that named
// file:line and on one an agent had already changed files for.
describe('reportHasCodeLocation: file and line anywhere in the report', () => {
  it('a description that names file:line counts; a bare URL or a time does not', () => {
    expect(reportHasCodeLocation(report({ description: 'The save button fires twice (features/pay/pay-button.tsx:42).' }))).toBe(true)
    expect(reportHasCodeLocation(report({ description: 'Broke at https://example.test/app.js after 10:42' }))).toBe(false)
  })

  it('a code-audit page that is a source file counts, from the page or the "Page:" line', () => {
    expect(reportHasCodeLocation(report({ environment: { url: 'app/words/page.tsx' } as ReportDetail['environment'] }))).toBe(true)
    expect(reportHasCodeLocation(report({ description: 'Missing label\nPage: app/(tabs)/home.tsx\nRule: a11y' }))).toBe(true)
    expect(reportHasCodeLocation(report({ environment: { url: 'https://example.test/words' } as ReportDetail['environment'] }))).toBe(false)
  })

  it('a check that named its file counts', () => {
    expect(reportHasCodeLocation(report({ custom_metadata: { file: 'src/App.tsx' } }))).toBe(true)
  })

  it('a fix attempt that changed files counts', () => {
    const attempt = { files_changed: ['src/a.ts'] } as NonNullable<ReportDetail['fix_attempts']>[number]
    expect(reportHasCodeLocation(report({ fix_attempts: [attempt] }))).toBe(true)
    expect(reportHasCodeLocation(report({ fix_attempts: [{ ...attempt, files_changed: [] }] }))).toBe(false)
  })
})

// Live walk 2026-12-04 (P4): report 049cd260, a UX scorecard cause, named the page and the fix
// and still read "no stack trace or file to change". An agent finds the page from the route.
describe('reportHasCodeLocation: a page and a fix in the report', () => {
  const SCORECARD = [
    'What happens: Trash icons in the Actions column have no visible name.',
    '',
    'Page:',
    '- Team members (/team?view=members), page score 7/10: Trash controls at the right edge of two rows',
    '',
    'Fix: Use visibly labelled Remove buttons with larger click targets.',
    'Done when: the next UX scorecard run lists none of these pages under this cause.',
  ].join('\n')

  it('a scorecard cause with a route and a Fix: line counts', () => {
    expect(reportHasCodeLocation(report({ description: SCORECARD, component: '/team?view=members' }))).toBe(true)
    // The Page: block alone names the route.
    expect(reportHasCodeLocation(report({ description: SCORECARD }))).toBe(true)
  })

  it('a page with no fix, or a fix with no page, still does not', () => {
    expect(reportHasCodeLocation(report({ description: SCORECARD.replace(/\nFix:.*\n/, '\n') , component: '/team' }))).toBe(false)
    expect(reportHasCodeLocation(report({ description: 'Fix: make the buttons bigger please' }))).toBe(false)
    expect(reportHasCodeLocation(report({ description: 'Fix: it', component: '/team' }))).toBe(false)
  })
})

// Owner's live walk 2026-12-09 (F16, F16b, F6): "no stack trace or file to change" showed on a
// person's console bug with a screenshot, on a dependency advisory and on a report with an agent PR.
describe('reportHasCodeLocation: a check that brings its own change', () => {
  const env = (environment: object) => ({ environment: environment as ReportDetail['environment'] })
  it('names the file, or has the migration drafted', () => {
    expect(reportHasCodeLocation(report({ source: 'native_config', ...env({ configPath: 'capacitor.config.json' }) }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'ai_scan', ...env({ aiScan: { file: '.claude/settings.json' } }) }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'security_check', ...env({ securityCheck: { migration: 'alter table a enable row level security;' } }) }))).toBe(true)
  })

  it('has nothing for an agent without one, and a setup task never has', () => {
    expect(reportHasCodeLocation(report({ source: 'native_config', ...env({}) }))).toBe(false)
    expect(reportHasCodeLocation(report({ source: 'security_check', component: 'database', ...env({ securityCheck: { migration: null } }) }))).toBe(false)
    expect(reportHasCodeLocation(report({ source: 'sdk_health', environment: null as unknown as ReportDetail['environment'] }))).toBe(false)
    // The same key on another source is somebody's own data.
    expect(reportHasCodeLocation(report({ source: 'sentry', ...env({ configPath: 'x' }) }))).toBe(false)
  })
})

describe('reportHasCodeLocation: advisories, agent PRs and what a person showed', () => {
  it('a dependency advisory or a dependency scan finding counts (the change is the manifest and lockfile)', () => {
    expect(reportHasCodeLocation(report({ source: 'security_advisory' }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'security_scan' }))).toBe(true)
    // "Update @capacitor/camera (major)" said there was no file to change (Bugs list review, 2026-12-28).
    expect(reportHasCodeLocation(report({ source: 'library_modernizer', component: '@capacitor/camera' }))).toBe(true)
  })

  it('a fix attempt that opened a PR counts, even before its files are read', () => {
    const attempt = { files_changed: [], pr_url: 'https://github.com/o/r/pull/9' } as unknown as NonNullable<ReportDetail['fix_attempts']>[number]
    expect(reportHasCodeLocation(report({ fix_attempts: [attempt] }))).toBe(true)
    expect(reportHasCodeLocation(report({ fix_attempts: [{ ...attempt, pr_url: null }] }))).toBe(false)
  })

  it("a person's report with a screenshot or steps counts; a check's screenshot does not", () => {
    expect(reportHasCodeLocation(report({ source: 'widget', screenshot_url: 'https://x.test/s.png' }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'widget', reproduction_steps: ['Open Settings', 'Press Save'] }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'widget', stage2_analysis: { reproductionSteps: ['Open /team'] } as ReportDetail['stage2_analysis'] }))).toBe(true)
    expect(reportHasCodeLocation(report({ source: 'widget', reproduction_steps: [] }))).toBe(false)
    expect(reportHasCodeLocation(report({ source: 'site_watch', screenshot_url: 'https://x.test/s.png' }))).toBe(false)
    expect(reportHasCodeLocation(report({ source: 'sentry', screenshot_url: 'https://x.test/s.png' }))).toBe(false)
  })
})
