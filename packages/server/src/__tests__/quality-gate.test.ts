/**
 * FILE: packages/server/src/__tests__/quality-gate.test.ts
 * PURPOSE: The quality gate for AI-made fixes (ADR 0102): which model wrote a
 *          screen change and whether this app trusts it, design rules on the
 *          added lines, screen scores before and after, first-time user tests,
 *          and the one verdict (ship / hold / needs_you). Missing evidence is
 *          "not checked", never a pass.
 */

import { describe, expect, it } from 'vitest'
import {
  designRuleHits,
  evaluateQuality,
  isUiPath,
  modelTrustedForUi,
  parseQualityPolicyPatch,
  qualityAllowsQueue,
  qualityPolicyFromRow,
  QUALITY_POLICY_DEFAULTS,
  type ChangedFile,
  type QualityInput,
} from '../../supabase/functions/_shared/quality-gate.ts'

const P = QUALITY_POLICY_DEFAULTS
const patch = (...added: string[]) => `@@ -1,1 +1,${added.length} @@\n${added.map((l) => `+${l}`).join('\n')}`

function input(over: Partial<QualityInput> = {}): QualityInput {
  return { files: [], filesComplete: true, model: 'grok-4.7-xhigh', scores: [], journeys: [], policy: P, ...over }
}

describe('what counts as a screen or copy change', () => {
  it('reads components, styles and locale files as screen changes, never tests', () => {
    expect(isUiPath('apps/web/src/components/Button.tsx')).toBe(true)
    expect(isUiPath('src/styles/app.css')).toBe(true)
    expect(isUiPath('locales/ja/common.json')).toBe(true)
    expect(isUiPath('apps/admin/src/lib/copy.ts')).toBe(true)
    expect(isUiPath('src/components/Button.test.tsx')).toBe(false)
    expect(isUiPath('src/__tests__/a.tsx')).toBe(false)
    expect(isUiPath('supabase/migrations/1_a.sql')).toBe(false)
    expect(isUiPath('src/lib/date.ts')).toBe(false)
  })
})

describe('model policy', () => {
  it('trusts the default top models, with or without a vendor prefix, and nothing cheap', () => {
    expect(modelTrustedForUi('grok-4.7-xhigh', P)).toBe(true)
    expect(modelTrustedForUi('claude-opus-5-5-medium', P)).toBe(true)
    expect(modelTrustedForUi('composer-2.5', P)).toBe(false)
    expect(modelTrustedForUi('cursor-grok-4.6-xhigh', P)).toBe(false)
    expect(modelTrustedForUi(null, P)).toBe(false)
  })

  it('a cheap model changing a screen needs a person, even when nothing else is wrong', () => {
    const r = evaluateQuality(input({ model: 'composer-2.5', files: [{ filename: 'src/Card.tsx', patch: patch('<p className="text-fg">Hi</p>') }] }))
    expect(r.verdict).toBe('needs_you')
    expect(r.reasons[0]).toContain('does not let composer-2.5 ship screen or copy changes')
  })

  it('an unknown model changing a screen needs a person', () => {
    const r = evaluateQuality(input({ model: null, files: [{ filename: 'src/Card.tsx', patch: patch('<p>Hi</p>') }] }))
    expect(r.verdict).toBe('needs_you')
  })

  it('a cheap model may ship a change with no screen or copy file', () => {
    const r = evaluateQuality(input({ model: 'composer-2.5', files: [{ filename: 'src/lib/date.ts', patch: patch('export const x = 1') }] }))
    expect(r.verdict).toBe('ship')
    expect(r.uiTouched).toBe(false)
  })

  it('an app can trust another model', () => {
    const policy = qualityPolicyFromRow({ quality_ui_models: ['composer-*'] })
    const r = evaluateQuality(input({ model: 'composer-2.5', policy, files: [{ filename: 'src/Card.tsx', patch: patch('<p>Hi</p>') }] }))
    expect(r.verdict).toBe('ship')
  })
})

describe('design rules', () => {
  const file = (name: string, ...added: string[]): ChangedFile => ({ filename: name, patch: patch(...added) })

  it('flags hex colours and one-off colour classes, but not anchors or token files', () => {
    const hits = designRuleHits(
      [
        file('src/Card.tsx', '<div style={{ padding: 4 }} className="bg-[#ff0000]" />', '<a href="#main">Skip</a>', 'const c = "#E8387F"'),
        file('src/styles/tokens.css', '--color-cta: #E8387F;'),
      ],
      P,
    )
    expect(hits.map((h) => h.rule).sort()).toEqual(['arbitrary-colour', 'hex-colour', 'hex-colour'].sort())
    expect(hits.every((h) => h.file === 'src/Card.tsx')).toBe(true)
  })

  it('flags a removed focus outline and a removed screen-reader name', () => {
    const hits = designRuleHits(
      [
        file('src/Button.tsx', '<button className="outline-none">x</button>'),
        { filename: 'src/Icon.tsx', patch: '@@ -1,1 +1,1 @@\n-<button aria-label="Close"><X /></button>\n+<button><X /></button>' },
      ],
      P,
    )
    expect(hits.map((h) => h.rule).sort()).toEqual(['a11y-name-removed', 'focus-outline-removed'])
  })

  it('keeps focus-visible outlines and moved screen-reader names', () => {
    const hits = designRuleHits(
      [
        file('src/Button.tsx', '<button className="outline-none focus-visible:ring-2">x</button>'),
        { filename: 'src/Icon.tsx', patch: '@@ -1,1 +1,1 @@\n-<button aria-label="Close"><X /></button>\n+<button aria-label="Close dialog"><X /></button>' },
      ],
      P,
    )
    expect(hits).toEqual([])
  })

  it('applies the app\'s banned words to screen files only', () => {
    const policy = qualityPolicyFromRow({ quality_banned_patterns: ['Lorem ipsum'] })
    const hits = designRuleHits([file('src/Empty.tsx', '<p>lorem ipsum dolor</p>'), file('src/lib/seed.ts', '"lorem ipsum"')], policy)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.rule).toBe('banned-text')
  })

  it('a broken rule holds the fix even from a trusted model', () => {
    const r = evaluateQuality(input({ files: [file('src/Card.tsx', 'const c = "#E8387F"')] }))
    expect(r.verdict).toBe('hold')
    expect(r.reasons[0]).toContain('hex code')
  })

  it('a screen file GitHub sent no diff for is "not checked", never a pass', () => {
    const r = evaluateQuality(input({ files: [{ filename: 'src/Card.tsx', patch: null }] }))
    const rules = r.checks.find((c) => c.id === 'design_rules')!
    expect(rules.status).toBe('not_checked')
    expect(r.notChecked.join(' ')).toContain('did not send the diff')
  })
})

describe('screen scores', () => {
  const ui: ChangedFile[] = [{ filename: 'src/Home.tsx', patch: patch('<h1>Hi</h1>') }]

  it('holds when a screen score drops by the app\'s limit or more', () => {
    const r = evaluateQuality(input({ files: ui, scores: [{ path: '/', before: 8, after: 6 }, { path: '/pricing', before: 7, after: 7 }] }))
    expect(r.verdict).toBe('hold')
    expect(r.reasons[0]).toBe('/ scored 8 before and 6 with this change.')
  })

  it('passes when no scored screen got worse', () => {
    const r = evaluateQuality(input({ files: ui, scores: [{ path: '/', before: 6, after: 8 }] }))
    expect(r.verdict).toBe('ship')
    expect(r.checks.find((c) => c.id === 'screens')!.status).toBe('pass')
  })

  it('no after-score is "not checked" and is listed, and needs a person when the app requires scores', () => {
    const shipped = evaluateQuality(input({ files: ui, scores: [{ path: '/', before: 8, after: null }] }))
    expect(shipped.verdict).toBe('ship')
    expect(shipped.notChecked.join(' ')).toContain('No screen score')
    const strict = evaluateQuality(input({ files: ui, policy: { ...P, requireScreens: true } }))
    expect(strict.verdict).toBe('needs_you')
  })
})

describe('first-time user tests', () => {
  it('a stalled test on the change holds it', () => {
    const r = evaluateQuality(input({ files: [{ filename: 'src/Signup.tsx', patch: patch('<form />') }], journeys: [{ goal: 'sign up', reached: false, stalledAt: '/signup' }] }))
    expect(r.verdict).toBe('hold')
    expect(r.reasons[0]).toContain('could not "sign up"')
  })
})

describe('the verdict', () => {
  it('a hold outranks a needs-you, and every failed check is a reason', () => {
    const r = evaluateQuality(
      input({ model: 'composer-2.5', files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }], scores: [{ path: '/', before: 9, after: 5 }] }),
    )
    expect(r.verdict).toBe('hold')
    expect(r.reasons).toHaveLength(2)
  })

  it('an incomplete file list counts as a screen change', () => {
    const r = evaluateQuality(input({ model: 'composer-2.5', filesComplete: false, files: [{ filename: 'src/lib/a.ts', patch: patch('x') }] }))
    expect(r.uiTouched).toBe(true)
    expect(r.verdict).toBe('needs_you')
    expect(r.notChecked[0]).toContain('more files than Mushi read')
  })

  it('with the gate off everything ships, and the checks are still shown', () => {
    const r = evaluateQuality(input({ policy: { ...P, enabled: false }, files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }] }))
    expect(r.verdict).toBe('ship')
    expect(r.reasons).toEqual(['The quality gate is off for this app.'])
    expect(r.checks.find((c) => c.id === 'design_rules')!.status).toBe('fail')
  })

  it('only a ship, or a head a person approved, may be queued', () => {
    expect(qualityAllowsQueue({ verdict: 'ship' })).toBe(true)
    expect(qualityAllowsQueue({ verdict: 'hold' })).toBe(false)
    expect(qualityAllowsQueue({ verdict: 'needs_you', approved_at: '2026-12-04T00:00:00Z' })).toBe(true)
    expect(qualityAllowsQueue(null)).toBe(false)
  })
})

describe('policy', () => {
  it('defaults every missing or bad field', () => {
    expect(qualityPolicyFromRow(null)).toEqual(P)
    expect(qualityPolicyFromRow({ quality_score_drop: 99, quality_ui_models: ['bad model name!'] })).toEqual({ ...P, uiModels: [] })
    expect(qualityPolicyFromRow({ quality_gate_enabled: false }).enabled).toBe(false)
  })

  it('validates a change and says what is wrong in plain words', () => {
    expect(parseQualityPolicyPatch({ uiModels: ['grok-4.7-*', ' grok-4.7-* '], scoreDrop: 2 })).toEqual({ ok: true, patch: { quality_ui_models: ['grok-4.7-*'], quality_score_drop: 2 } })
    expect(parseQualityPolicyPatch({ scoreDrop: 0 })).toEqual({ ok: false, message: 'scoreDrop is 1 to 10 points.' })
    expect(parseQualityPolicyPatch({ uiModels: ['a b'] }).ok).toBe(false)
    expect(parseQualityPolicyPatch({ rollbackWorkflow: '.github/workflows/deploy.yml' })).toEqual({ ok: true, patch: { rollback_workflow: '.github/workflows/deploy.yml' } })
    expect(parseQualityPolicyPatch({ rollbackWorkflow: '../../etc/passwd' }).ok).toBe(false)
    expect(parseQualityPolicyPatch({})).toEqual({ ok: false, message: 'Nothing to change.' })
  })
})
