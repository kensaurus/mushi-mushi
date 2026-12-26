/**
 * @vitest-environment jsdom
 *
 * The comprehension guard (2026-12-05, lib/comprehension.ts): a rendered page
 * must read. It fails on a sentence shown twice, a raw SQL name / UUID / CLI
 * command outside a closed <details>, and a status word outside OK / Needs you
 * / Not checked / Running.
 *
 * Operator pages (review r7 S1, 2026-12-11) are held to the same rules: the "unknown is not zero"
 * render contract is operatorDisplays.test.tsx (listed below), and scripts/check-operator-displays.mjs
 * reads the server text they show ("Fixed") and the one rule for an undone fix (isFixUndone).
 *
 * Two parts:
 *  1. The checker itself, on the shapes the 2026-12-05 live walk found.
 *  2. A ratchet: every page in COVERED_PAGE_TESTS runs the checker on its
 *     rendered page. The list only grows; removing a page fails here.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { comprehensionProblems, repeatedSentences, visibleText } from '../lib/comprehension'
import { StatusWord } from '../components/ui/StatusWord'
import { Details } from '../components/ui/Details'
import { STATUS_WORDS } from '../lib/statusWords'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el
}

describe('comprehension checker', () => {
  it('finds a sentence said twice (the "Next:" line and its row, live walk 2026-12-05)', () => {
    const el = html(`
      <p>Next: Supabase data: 5 open findings. None was tested live: Mushi has no public key for this project.</p>
      <ul><li>Supabase data: 5 open findings. None was tested live: Mushi has no public key for this project.</li></ul>`)
    expect(comprehensionProblems(el)).toEqual(['repeat: 2x "None was tested live: Mushi has no public key for this project."'])
  })

  it('ignores short repeats: row controls and labels ("Fix it", "Keep", "Meant to be this way?")', () => {
    const el = html('<ul><li>Fix it</li><li>Fix it</li><li>Keep</li><li>Keep</li><li>Meant to be this way?</li><li>Meant to be this way?</li></ul>')
    expect(comprehensionProblems(el)).toEqual([])
  })

  it('reads "the same sentence" by the rule Mushi check uses on a diff: case and the closing mark do not count', () => {
    const text = ['Nothing was tested live on this app.', 'NOTHING was tested live on this app!'].join('\n')
    expect(repeatedSentences(text)).toEqual(['2x "Nothing was tested live on this app."'])
  })

  it('lets a page allow a per-row sentence on purpose', () => {
    const row = '<li>The fix shipped in PR #12 and is running in production.</li>'
    expect(repeatedSentences(visibleText(html(`<ul>${row}${row}</ul>`)), [/^The fix shipped in PR/])).toEqual([])
  })

  it('finds raw SQL names, UUIDs and CLI commands in the visible text', () => {
    const el = html(`
      <p>Run npx mushi-mushi security scan --push in CI to read all of it.</p>
      <code>public.notes.notes_owner_select</code>
      <p>fix 25dd9c7b-a7b0-40bc-b2e2-e5742bc1ecd7 shows as running</p>`)
    expect(comprehensionProblems(el)).toEqual([
      'raw-id: SQL name: public.notes.notes_owner_select',
      'raw-id: UUID: 25dd9c7b-a7b0-40bc-b2e2-e5742bc1ecd7',
      'raw-id: CLI command: npx mushi-mushi',
    ])
  })

  it('does not read a closed <details> (its summary still counts), sr-only or aria-hidden text', () => {
    const el = html(`
      <details><summary>Review 2 policies</summary><code>public.notes.a</code><code>public.notes.b</code></details>
      <span class="sr-only">public.notes.c</span><span aria-hidden="true">npx thing</span>`)
    expect(visibleText(el)).toBe('Review 2 policies')
    expect(comprehensionProblems(el)).toEqual([])
    el.querySelector('details')!.setAttribute('open', '')
    expect(comprehensionProblems(el)).toHaveLength(2)
  })

  it('accepts only the shared status words, in StatusWord and in a status region', () => {
    const el = html(`
      <div data-status-region>
        <span data-badge="tag">Partly checked</span>
        <span data-testid="status-pill">OK</span>
      </div>
      <span data-status-word="ok">Healthy</span>`)
    expect(comprehensionProblems(el)).toEqual(['vocabulary: "Healthy"', 'vocabulary: "Partly checked"'])
  })

  it('StatusWord renders only the shared words, and Details starts closed', () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => {
      root.render(createElement('div', null,
        createElement(StatusWord, { state: 'ok' }),
        createElement(StatusWord, { state: 'blocks' }),
        createElement(StatusWord, { state: 'not_checked' }),
        createElement(Details, { summary: 'Command', children: createElement('code', null, 'npx mushi-mushi security scan') }),
      ))
    })
    // Each status word is its own cell; a closed Details shows only its summary.
    expect(visibleText(host)).toBe('OK\nNeeds you\nNot checked\nCommand')
    expect(comprehensionProblems(host)).toEqual([])
    for (const w of host.querySelectorAll('[data-status-word]')) expect(STATUS_WORDS.has(w.textContent!.trim())).toBe(true)
    act(() => root.unmount())
  })
})

/**
 * Pages whose test renders the page and asserts comprehensionProblems(...) is
 * empty. Add a page when its comprehension pass lands; never remove one.
 */
const COVERED_PAGE_TESTS = [
  'pages/DesignPage.test.tsx',
  'components/security/ReadyToShipCard.test.tsx',
  'pages/SecurityPage.test.tsx',
  'pages/PipelinePage.test.tsx',
  'components/home/HomeSections.test.tsx',
  'components/pipeline/WorkersPanel.test.tsx',
  'components/fullstack-audit/CheckPane.test.tsx',
  'pages/firstScreens.render.test.tsx',
  'pages/McpAuthPage.test.tsx',
  'components/ops/OpsAlertRules.test.tsx',
  // ADR 0131 N4 (2026-12-08): the Fixes queue, Pull requests and Settings › AI keys.
  'pages/FixesPage.test.tsx',
  'pages/RepoPage.reload.test.tsx',
  'pages/SettingsPage.controls.test.tsx',
  // ADR 0131 (2026-12-08): Home's "Where flow breaks", the bug page's Felt · Broke · Saw and the Fixes andon.
  'components/home/FlowBreaksCard.test.tsx',
  'components/report-detail/FeltBrokeSawStrip.test.tsx',
  'components/fixes/FixStopsAndon.test.tsx',
  // ADR 0131 live walk finding 2: the bug page's manual workflow step and retries flag, not a second status.
  'components/report-detail/WorkflowStepOverride.test.tsx',
  // ADR 0131 N3/N4 live walk findings 1 and 5: the failed-fix reason and repo-check block, one agent name.
  'components/report-detail/BugStateBar.test.tsx',
  'components/fixes/RepoCheckBlockNote.test.tsx',
  'components/report-detail/AgentTracePanel.test.tsx',
  'pages/FixesQueuePage.repoCheck.test.tsx',
  // ADR 0131, repair.md: the bug page's repair line (who noticed, how it was fixed, the reporter told).
  'components/report-detail/RepairTrail.test.tsx',
  // ADR 0136: Security › Encryption, post-quantum readiness one row per layer.
  'components/security/EncryptionSection.test.tsx',
  // Owner's live walk 2026-12-09 (F5): the bug page's held PR, with the review's findings and Ask for changes.
  'components/report-detail/ReportFixActions.review.test.tsx',
  // Owner's review 2026-12-09 (P1-8): the Judge page's Promise health, N1–N7 with what is computed.
  'components/judge/PromiseHealthSection.test.tsx',
  // Review r7 S1 (2026-12-11): Mushi Mushi's own displays (Home, Judge, Promise health, Supervision,
  // Fixes) drawn with every unread value null: no 0 from a null, and the comprehension check.
  'design-system/operatorDisplays.test.tsx',
] as const

// Owner's console audit, 2026-12-16: counting words rewarded cryptic text. A code a first-timer
// cannot read is a problem; a unit every reader knows is not.
describe('comprehension checker: codes', () => {
  it('flags day, hour and count codes and percentile codes', () => {
    const el = html('<p>Your users · 7d · n3 · 12 Dec</p><p>Slowest tap (p95)</p><p>Deployed 37h ago</p>')
    expect(comprehensionProblems(el)).toEqual([
      'code: a time unit as a code: "7d"',
      'code: a time unit as a code: "37h"',
      'code: an "n" count: "n3"',
      'code: a percentile code: "p95"',
    ])
  })

  it('reads spelled-out words, known units and class-like text as fine', () => {
    const el = html('<p>Your users · 7 days · 3 reports · 12 Dec</p><p>412 ms · 3 KB · 80%</p><p>no reports yet</p>')
    expect(comprehensionProblems(el)).toEqual([])
  })
})

describe('comprehension ratchet', () => {
  it.each(COVERED_PAGE_TESTS)('%s runs the comprehension check on its rendered page', (file) => {
    const src = readFileSync(resolve(__dirname, '..', file), 'utf8')
    expect(src).toMatch(/comprehensionProblems\(/)
  })
})
