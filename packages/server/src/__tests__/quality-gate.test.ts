/**
 * FILE: packages/server/src/__tests__/quality-gate.test.ts
 * PURPOSE: The quality gate for AI-made fixes (ADR 0102): which model wrote a
 *          screen change and whether this app trusts it, design rules on the
 *          added lines, screen scores before and after, first-time user tests,
 *          and the one verdict (ship / hold / needs_you). Missing evidence is
 *          "not checked", never a pass. Also: path risk tiers, the PR title,
 *          a model losing trust on its record, the AI review only adding a
 *          stop, and the gate's off / warn / block mode.
 */

import { describe, expect, it } from 'vitest'
import {
  aiReviewCheck,
  changeRisk,
  designRuleHits,
  evaluateQuality,
  isGenericTitle,
  isUiPath,
  modelStanding,
  modelTrustedForUi,
  parseQualityPolicyPatch,
  pathRisk,
  qualityAllows,
  qualityPolicyFromRow,
  QUALITY_POLICY_DEFAULTS,
  riskCheck,
  type ChangedFile,
  type QualityInput,
} from '../../supabase/functions/_shared/quality-gate.ts'
import type { PairPage } from '../../supabase/functions/_shared/screen-pair.ts'

const P = QUALITY_POLICY_DEFAULTS
const patch = (...added: string[]) => `@@ -1,1 +1,${added.length} @@\n${added.map((l) => `+${l}`).join('\n')}`

function input(over: Partial<QualityInput> = {}): QualityInput {
  return { files: [], filesComplete: true, model: 'grok-4.7-xhigh', screenPair: null, journeys: [], policy: P, ...over }
}

/** A fix's own base/head capture (ADR 0112): two judgments per side, a changed picture. Null before = no base; null after = not scored. */
function pairOf(rows: Array<{ path: string; before: number | null; after: number | null }>): PairPage[] {
  const side = (v: number | null, hash: string) => ({ judgments: v === null ? [] : [v, v], shotHash: hash, broken: false, signInNeeded: false })
  return rows.map((r) => ({ path: r.path, base: r.before === null ? null : side(r.before, 'base'), head: side(r.after, 'head') }))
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

  it('an app can trust another model (once something checked the screen)', () => {
    const policy = qualityPolicyFromRow({ quality_ui_models: ['composer-*'] })
    const r = evaluateQuality(input({ model: 'composer-2.5', policy, files: [{ filename: 'src/Card.tsx', patch: patch('<p>Hi</p>') }], screenPair: pairOf([{ path: '/', before: 7, after: 7 }]) }))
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

  it('counts visible text added to the same control as its new name (tsumagoi #1517)', () => {
    const patch = [
      '@@ -40,9 +40,10 @@ export function AppHeader() {',
      '           aria-haspopup="dialog"',
      "-          aria-label={t('nav.menu', 'Menu')}",
      '+          aria-controls="rb-site-menu"',
      '           onClick={() => (open ? dismissSheet() : setOpen(true))}',
      '         >',
      '           {open ? <X size={20} /> : <Menu size={20} />}',
      "+          <span className=\"rb-header__menu-label\">{open ? t('nav.closeMenu') : t('nav.menu')}</span>",
      '         </button>',
    ].join('\n')
    expect(designRuleHits([{ filename: 'src/components/app/rebrand/AppHeader.tsx', patch }], P)).toEqual([])
    // Text added in another hunk does not excuse a name removed here, and an empty or icon-only
    // child is no name.
    const elsewhere = '@@ -1,1 +1,1 @@\n-<button aria-label="Close"><X /></button>\n+<button><X /></button>\n@@ -30,1 +30,2 @@\n <footer>\n+<p>Thanks for visiting</p>'
    expect(designRuleHits([{ filename: 'src/Icon.tsx', patch: elsewhere }], P).map((h) => h.rule)).toEqual(['a11y-name-removed'])
    const iconOnly = '@@ -1,2 +1,2 @@\n-<button aria-label="Close">\n+<button>\n+<span><X /></span>'
    expect(designRuleHits([{ filename: 'src/Icon.tsx', patch: iconOnly }], P).map((h) => h.rule)).toEqual(['a11y-name-removed'])
  })

  // ADR 0116 Block promotion (lead 2026-12-06): each case below is the shape of a hold an independent
  // sample of 40 found wrong. Design rules held wrongly 8 times out of 8.
  // #1411 (pr_checks 89e8f1d0): a section's aria-labelledby went with the heading it pointed to.
  it('a11y: aria-labelledby removed together with the element it points to loses nothing (mushi-mushi #1411)', () => {
    const both = [
      '@@ -40,8 +40,3 @@ export function OverviewPage() {',
      '   <div className="page">',
      '-      <section aria-labelledby="overview-needs-attention">',
      '-        <h3',
      '-          id="overview-needs-attention"',
      '-        >Needs attention</h3>',
      '+      <Panel>',
      '         {items}',
      '-      </section>',
      '+      </Panel>',
      '   </div>',
    ].join('\n')
    expect(designRuleHits([{ filename: 'apps/admin/src/pages/OverviewPage.tsx', patch: both }], P)).toEqual([])
    // The heading stays (its id is kept or added back): the section lost its name.
    const kept = both.replace('-          id="overview-needs-attention"', '           id="overview-needs-attention"').replace('-        <h3', '         <h3').replace('-        >Needs attention</h3>', '         >Needs attention</h3>')
    expect(designRuleHits([{ filename: 'apps/admin/src/pages/OverviewPage.tsx', patch: kept }], P).map((h) => h.rule)).toEqual(['a11y-name-removed'])
    // The heading is rewritten with the same id: it is still on the page, so the section lost its name.
    const moved = both.replace('+      <Panel>', '+      <Panel>\n+        <Heading\n+          id="overview-needs-attention"\n+        />')
    expect(designRuleHits([{ filename: 'apps/admin/src/pages/OverviewPage.tsx', patch: moved }], P).map((h) => h.rule)).toEqual(['a11y-name-removed'])
  })

  describe('false holds from the hold sample', () => {
    it('hex: an issue reference or a hex inside a comment is not a colour (mushi-mushi #1400, yen-yen #705)', () => {
      const hits = designRuleHits([
        file('src/components/SharedCatalog.tsx', ' * PURPOSE: the Sources tab section (issue #1399). The skill', '// the old palette (since #207)', 'const x = 1 /* was #abc */'),
        { filename: 'src/Cards.tsx', patch: '@@ -1,2 +1,3 @@\n /**\n+ * Colours #fff and #E8387F are named in this comment only.\n  */' },
      ], P)
      expect(hits).toEqual([])
      // A colour in code is still one.
      expect(designRuleHits([file('src/Card.tsx', 'const c = "#E8387F" // brand')], P).map((h) => h.rule)).toEqual(['hex-colour'])
    })

    it('hex: a colour already on the line before an edit for another reason is not new (help-her-take-photo #438)', () => {
      const edit = '@@ -1,1 +1,1 @@\n-<link rel="mask-icon" href={`${BASE}/old.svg`} color="#FB5C4D" />\n+<link rel="mask-icon" href={`${BASE}/new.png`} color="#FB5C4D" />'
      expect(designRuleHits([{ filename: 'app/+html.tsx', patch: edit }], P)).toEqual([])
      const changed = '@@ -1,1 +1,1 @@\n-<link rel="mask-icon" color="#FB5C4D" />\n+<link rel="mask-icon" color="#123456" />'
      expect(designRuleHits([{ filename: 'app/+html.tsx', patch: changed }], P).map((h) => h.rule)).toEqual(['hex-colour'])
    })

    it('a11y: an element deleted outright takes its name with it (mushi-mushi #1405, yen-yen #696)', () => {
      const toolbar = [
        '@@ -10,9 +10,3 @@ export function Header() {',
        '   <div className="bar">',
        '-    <div',
        '-      role="toolbar"',
        '-      aria-label="Toolbar"',
        '-    >',
        "-      <button aria-label=\"Shortcuts\" onClick={open}><Keyboard /></button>",
        '-    </div>',
        '     <Bell />',
        '   </div>',
      ].join('\n')
      expect(designRuleHits([{ filename: 'src/components/Layout.tsx', patch: toolbar }], P)).toEqual([])
      const deleted = '@@ -1,3 +0,0 @@\n-export function Card() {\n-  return <section aria-labelledby="card-title"><h2 id="card-title">Add</h2></section>\n-}'
      expect(designRuleHits([{ filename: 'src/components/AddCard.tsx', patch: deleted }], P)).toEqual([])
    })

    it('a11y: a name moved into a child component this change adds a name in is kept (yen-yen #692)', () => {
      const page = '@@ -5,4 +5,3 @@\n   <Section>\n-    <nav aria-label="Buckets" className="flex">\n-      {links}\n-    </nav>\n+    <BucketNav lang="en" counts={counts} />\n   </Section>'
      const child = '@@ -0,0 +1,3 @@\n+export function BucketNav({ lang }: Props) {\n+  return <nav aria-label={lang === \'ja\' ? \'4つの分類\' : \'Buckets\'}>{links}</nav>\n+}'
      expect(designRuleHits([{ filename: 'app/kakeibo/page.tsx', patch: page }, { filename: 'components/marketing/bucket-nav.tsx', patch: child }], P)).toEqual([])
    })

    it('focus outline: only on something a keyboard can focus, never in print (tsumagoi #1509)', () => {
      const css = (...lines: string[]) => ({ filename: 'src/styles/rules.css', patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}` })
      expect(designRuleHits([css('@media print {', '  .rule.card {', '    outline: none;', '  }', '}')], P)).toEqual([])
      expect(designRuleHits([css('.rule__item {', '  outline: none;', '}')], P)).toEqual([])
      expect(designRuleHits([css('@media print {', '  button {', '    outline: none;', '  }', '}')], P)).toEqual([])
      expect(designRuleHits([css('.rule a:focus {', '  outline: none;', '}')], P).map((h) => h.rule)).toEqual(['focus-outline-removed'])
      expect(designRuleHits([css('button {', '  outline: 0;', '}')], P).map((h) => h.rule)).toEqual(['focus-outline-removed'])
      expect(designRuleHits([file('src/List.tsx', '<li className="outline-none">x</li>')], P)).toEqual([])
      expect(designRuleHits([file('src/Row.tsx', '<div tabIndex={0} className="outline-none">x</div>')], P).map((h) => h.rule)).toEqual(['focus-outline-removed'])
    })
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
    expect(r.notChecked.join(' ')).toContain('GitHub sent no diff for 1 screen file (src/Card.tsx)')
  })
})

describe('screen scores', () => {
  const ui: ChangedFile[] = [{ filename: 'src/Home.tsx', patch: patch('<h1>Hi</h1>') }]

  it('holds when a screen of the fix\'s own base/head pair drops by the app\'s limit (2 by default) on two judgments', () => {
    // Changed 2026-12-04 (ADR 0112): compared with the fix's own base, not any earlier run of the app.
    const r = evaluateQuality(input({ files: ui, screenPair: pairOf([{ path: '/', before: 8, after: 6 }, { path: '/pricing', before: 7, after: 7 }]) }))
    expect(r.verdict).toBe('hold')
    expect(r.reasons[0]).toBe('/ fell 2 on two judgments of each side (noise ±0.5; the hold line is 2).')
    expect(r.checks.find((c) => c.id === 'screens')!.label).toBe('Screens: 8 → 6 on / (held)')
  })

  it('passes when no scored screen got worse', () => {
    const r = evaluateQuality(input({ files: ui, screenPair: pairOf([{ path: '/', before: 6, after: 8 }]) }))
    expect(r.verdict).toBe('ship')
    expect(r.checks.find((c) => c.id === 'screens')!.status).toBe('pass')
  })

  it('a page of the pair not scored is never a pass; with no pair at all, the old rule stands', () => {
    // Changed 2026-12-04 (ADR 0112): a pair with a page Mushi could not compare asks a person, whatever else passed.
    const unchecked = evaluateQuality(input({ files: ui, screenPair: pairOf([{ path: '/', before: 8, after: null }]), journeys: [{ goal: 'see the home page', reached: true, stalledAt: null }] }))
    expect(unchecked.verdict).toBe('needs_you')
    expect(unchecked.reasons.join(' ')).toContain('A page Mushi Mushi could not compare is never a pass.')
    // No pair: not checked and listed; a passing user test lets it ship, as before.
    const tested = evaluateQuality(input({ files: ui, journeys: [{ goal: 'see the home page', reached: true, stalledAt: null }] }))
    expect(tested.verdict).toBe('ship')
    expect(tested.notChecked.join(' ')).toContain('were not captured against its base yet')
    const nothing = evaluateQuality(input({ files: ui }))
    expect(nothing.verdict).toBe('needs_you')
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
      input({ model: 'composer-2.5', files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }], screenPair: pairOf([{ path: '/', before: 9, after: 5 }]) }),
    )
    expect(r.verdict).toBe('hold')
    expect(r.reasons).toHaveLength(2)
  })

  it('an incomplete file list counts as a screen change', () => {
    const r = evaluateQuality(input({ model: 'composer-2.5', filesComplete: false, files: [{ filename: 'src/lib/a.ts', patch: patch('x') }] }))
    expect(r.uiTouched).toBe(true)
    expect(r.verdict).toBe('needs_you')
    expect(r.notChecked[0]).toContain('more files than Mushi Mushi read')
  })

  it('with the gate off everything ships, and the checks are still shown', () => {
    const r = evaluateQuality(input({ policy: { ...P, mode: 'off' }, files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }] }))
    expect(r.verdict).toBe('ship')
    expect(r.reasons).toEqual(['The quality gate is off for this app.'])
    expect(r.checks.find((c) => c.id === 'design_rules')!.status).toBe('fail')
  })

  it('in block mode only a ship, or a head a person approved, may merge on its own; no verdict is a stop', () => {
    expect(qualityAllows('block', { verdict: 'ship' })).toBe(true)
    expect(qualityAllows('block', { verdict: 'hold' })).toBe(false)
    expect(qualityAllows('block', { verdict: 'needs_you', approvedAt: '2026-12-04T00:00:00Z' })).toBe(true)
    expect(qualityAllows('block', null)).toBe(false)
  })

  it('warn shows the verdict but stops nothing; off stops nothing', () => {
    expect(qualityAllows('warn', { verdict: 'hold' })).toBe(true)
    expect(qualityAllows('off', null)).toBe(true)
    const warned = evaluateQuality(input({ policy: { ...P, mode: 'warn' }, files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }] }))
    expect(warned.verdict).toBe('hold')
  })

  it('a UI change nothing checked needs a person even from a trusted model', () => {
    const r = evaluateQuality(input({ files: [{ filename: 'src/Card.tsx', patch: patch('<p className="text-fg">Hi</p>') }] }))
    expect(r.verdict).toBe('needs_you')
    expect(r.reasons).toHaveLength(1)
    expect(r.reasons[0]).toContain('nothing checked them')
  })
})

describe('risk by path', () => {
  const f = (filename: string): ChangedFile => ({ filename, patch: patch('x') })

  it('reads the database, CI, dependencies, agent instructions, sign-in and payments as high', () => {
    for (const p of [
      'packages/server/supabase/migrations/20261204_a.sql',
      '.github/workflows/ci.yml',
      'package.json',
      'pnpm-lock.yaml',
      'CLAUDE.md',
      '.cursor/rules/a.mdc',
      'src/lib/auth/session.ts',
      'src/hooks/useAuth.ts',
      'src/features/billing/Plan.tsx',
      'android/app/src/main/AndroidManifest.xml',
    ]) {
      expect(pathRisk(p).tier, p).toBe('high')
    }
  })

  // 2026-12-05: config that silences checks, security headers, access rules and edge functions.
  it('reads lint, type and ratchet config, .npmrc, next.config, middleware, Firebase rules and edge functions as high', () => {
    for (const p of [
      'eslint.config.mjs',
      'apps/web/.eslintrc.json',
      'tsconfig.json',
      'packages/core/tsconfig.build.json',
      'knip.json',
      'biome.json',
      'scripts/knip-baseline.json',
      '.npmrc',
      'apps/web/next.config.ts',
      'middleware.ts',
      'src/middleware.ts',
      'proxy.ts',
      'firestore.rules',
      'storage.rules',
      'supabase/functions/x/index.ts',
      'packages/server/supabase/functions/_shared/a.ts',
    ]) {
      expect(pathRisk(p).tier, p).toBe('high')
    }
    expect(pathRisk('eslint.config.mjs').what).toBe('checks and build config')
    expect(pathRisk('apps/web/next.config.ts').what).toBe('security headers')
    expect(pathRisk('supabase/functions/x/index.ts').what).toBe('server functions')
    // Names that only look alike stay medium.
    expect(pathRisk('src/lib/proxy-image.ts').tier).toBe('medium')
    expect(pathRisk('src/features/deep/nested/area/proxy.ts').tier).toBe('medium')
    expect(pathRisk('src/screens/baseline.png').tier).toBe('low')
  })

  it('does not read words that merely contain a sensitive word as high', () => {
    expect(pathRisk('src/features/lessons/LessonCard.tsx').tier).toBe('medium')
    expect(pathRisk('src/components/AuthorByline.tsx').tier).toBe('medium')
    expect(pathRisk('src/pages/miracle.tsx').tier).toBe('medium')
  })

  it('names each high-risk area once, joined with "and"', () => {
    const two = riskCheck([f('supabase/functions/auth/session.ts'), f('supabase/migrations/1.sql')], true).detail
    expect(two).toBe('It changes sign-in and the database (supabase/functions/auth/session.ts and 1 more), so a person looks first, whichever model wrote it.')
    const three = riskCheck([f('src/lib/auth.ts'), f('supabase/migrations/1.sql'), f('.github/workflows/ci.yml')], true).detail
    expect(three).toContain('It changes sign-in, the database and CI (')
    expect(riskCheck([f('supabase/migrations/1.sql')], true).detail).toContain('It changes the database (supabase/migrations/1.sql)')
  })

  it('reads copy, styles, docs and tests as low, and other code as medium', () => {
    expect(changeRisk([f('locales/ja/common.json'), f('src/styles/app.css'), f('docs/a.md'), f('src/a.test.ts')], true).tier).toBe('low')
    expect(changeRisk([f('src/styles/app.css'), f('src/lib/date.ts')], true).tier).toBe('medium')
    expect(changeRisk([f('src/lib/date.ts')], false).tier).toBe('high')
  })

  it('a high-risk change needs a person whichever model wrote it, screen change or not', () => {
    const r = evaluateQuality(input({ model: 'claude-opus-5-5', files: [f('supabase/migrations/1_grants.sql')] }))
    expect(r.uiTouched).toBe(false)
    expect(r.verdict).toBe('needs_you')
    expect(r.riskTier).toBe('high')
    expect(r.reasons[0]).toContain('the database')
  })

  it('names each area a high-risk change touches once, joined in plain words', () => {
    expect(pathRisk('src/lib/auth/session.ts').what).toBe('sign-in')
    expect(pathRisk('packages/server/src/__tests__/rls-policies.test.ts').what).toBe('permissions')
    expect(pathRisk('src/lib/secrets.ts').what).toBe('secrets')
    expect(pathRisk('src/features/billing/Plan.tsx').what).toBe('payments')
    const two = riskCheck([f('supabase/migrations/1_grants.sql'), f('packages/server/src/__tests__/rls-policies.test.ts')], true)
    expect(two.detail).toBe('It changes the database and permissions (supabase/migrations/1_grants.sql and 1 more), so a person looks first, whichever model wrote it.')
    const three = riskCheck([f('.github/workflows/ci.yml'), f('src/hooks/useAuth.ts'), f('src/features/billing/Plan.tsx')], true)
    expect(three.detail.startsWith('It changes CI, sign-in and payments (')).toBe(true)
  })
})

describe('the pull request title', () => {
  it('holds a title that says nothing', () => {
    expect(isGenericTitle('fix: fix the reported bug')).toBe(true)
    expect(isGenericTitle('fix: bug fix (MUSHI-3a17d2bf)')).toBe(true)
    expect(isGenericTitle('Fix issue')).toBe(true)
    expect(isGenericTitle('fix(ui): small improvements')).toBe(true)
    const r = evaluateQuality(input({ title: 'fix: fix the reported bug', files: [{ filename: 'src/lib/date.ts', patch: patch('x') }] }))
    expect(r.verdict).toBe('hold')
    expect(r.reasons[0]).toContain('does not say what changed')
  })

  it('keeps real worker titles, with their prefix, MUSHI tag and cut ending', () => {
    expect(isGenericTitle('fix: known security hole in qs 6.16.0: upgrade to 6.16.1 (MUSHI-e83fe51f)')).toBe(false)
    expect(isGenericTitle('fix: scoped_rate_limit_claim RPC hits Postgres… (MUSHI-df4737f0)')).toBe(false)
    expect(isGenericTitle('fix(journeys): let a person see the whole flow map')).toBe(false)
  })

  it('an unread title is "not checked", not a hold', () => {
    const r = evaluateQuality(input({ files: [{ filename: 'src/lib/date.ts', patch: patch('x') }] }))
    expect(r.checks.find((c) => c.id === 'title')!.status).toBe('not_checked')
    expect(r.verdict).toBe('ship')
  })
})

describe('a model losing trust on its record', () => {
  it('two reverts, or three holds-or-reverts at 30% or more, demote it', () => {
    expect(modelStanding({ fixes: 20, holds: 0, reverts: 2 }).demoted).toBe(true)
    expect(modelStanding({ fixes: 8, holds: 3, reverts: 0 }).demoted).toBe(true)
    expect(modelStanding({ fixes: 20, holds: 3, reverts: 0 }).demoted).toBe(false)
    expect(modelStanding({ fixes: 2, holds: 1, reverts: 1 }).demoted).toBe(false)
    expect(modelStanding(null).demoted).toBe(false)
  })

  it('a demoted model needs a person even off the screens and even when the app trusts it', () => {
    const r = evaluateQuality(input({ model: 'grok-4.7-xhigh', modelRecord: { fixes: 6, holds: 2, reverts: 1 }, files: [{ filename: 'src/lib/date.ts', patch: patch('x') }] }))
    expect(r.verdict).toBe('needs_you')
    expect(r.reasons[0]).toContain('lost this app\'s trust')
  })

  it('a good record never grants trust to a model off the list', () => {
    const r = evaluateQuality(input({ model: 'composer-2.5', modelRecord: { fixes: 50, holds: 0, reverts: 0 }, files: [{ filename: 'src/Card.tsx', patch: patch('<p>Hi</p>') }], screenPair: pairOf([{ path: '/', before: 7, after: 8 }]) }))
    expect(r.verdict).toBe('needs_you')
  })
})

describe('the AI review only adds a stop', () => {
  it('a hold from the AI review holds, a fix-first asks a person', () => {
    expect(aiReviewCheck('hold').status).toBe('fail')
    expect(aiReviewCheck('fix_first').status).toBe('needs_person')
    const r = evaluateQuality(input({ aiReview: 'hold', files: [{ filename: 'src/lib/date.ts', patch: patch('x') }] }))
    expect(r.verdict).toBe('hold')
  })

  it('a merge verdict lifts nothing another check found', () => {
    const r = evaluateQuality(input({ aiReview: 'merge', model: 'composer-2.5', files: [{ filename: 'src/Card.tsx', patch: patch('<p>Hi</p>') }], screenPair: pairOf([{ path: '/', before: 7, after: 7 }]) }))
    expect(r.verdict).toBe('needs_you')
    const held = evaluateQuality(input({ aiReview: 'merge', files: [{ filename: 'src/Card.tsx', patch: patch('const c = "#fff"') }] }))
    expect(held.verdict).toBe('hold')
  })
})

describe('policy', () => {
  it('defaults every missing or bad field', () => {
    expect(qualityPolicyFromRow(null)).toEqual(P)
    expect(qualityPolicyFromRow({ quality_score_drop: 99, quality_ui_models: ['bad model name!'] })).toEqual({ ...P, uiModels: [] })
    expect(qualityPolicyFromRow({ quality_gate_mode: 'warn' }).mode).toBe('warn')
    expect(qualityPolicyFromRow({ quality_gate_mode: 'maybe' }).mode).toBe('block')
    expect(P.mode).toBe('block')
  })

  it('a mode change needs a reason; the first console build\'s enabled flag maps to block / off', () => {
    expect(parseQualityPolicyPatch({ mode: 'warn' })).toEqual({ ok: false, message: 'Say why you change the gate\'s mode (a few words). It goes to the audit log.' })
    expect(parseQualityPolicyPatch({ mode: 'warn', reason: 'trial week' })).toEqual({ ok: true, patch: { quality_gate_mode: 'warn' } })
    expect(parseQualityPolicyPatch({ mode: 'on', reason: 'x y z' })).toEqual({ ok: false, message: 'mode is off, warn or block.' })
    expect(parseQualityPolicyPatch({ enabled: false, reason: 'not now' })).toEqual({ ok: true, patch: { quality_gate_mode: 'off' } })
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

// Judge noise (2026-12-04): the same build judged twice moves a page by about 0.5 (p90 1.7), so a
// 1-point line held about 44% of untouched pages. New apps start at 2 (migration default and code).
describe('the score-drop default', () => {
  it('is 2 points, in the code and in the migration', async () => {
    const { QUALITY_POLICY_DEFAULTS, qualityPolicyFromRow } = await import('../../supabase/functions/_shared/quality-gate.ts')
    expect(QUALITY_POLICY_DEFAULTS.scoreDrop).toBe(2)
    expect(qualityPolicyFromRow({}).scoreDrop).toBe(2)
    const { readFileSync } = await import('node:fs')
    const sql = readFileSync(new URL('../../supabase/migrations/20261204500000_quality_gate.sql', import.meta.url), 'utf8')
    expect(sql).toMatch(/quality_score_drop smallint NOT NULL DEFAULT 2[^0-9]/)
  })
})

// Review r4 P1-5 (2026-12-15): how serious a high-risk change is.
describe('riskSeverity', async () => {
  const { riskSeverity } = await import('../../supabase/functions/_shared/quality-gate.ts')
  it('sign-in, money, data and server code are tier 1; dependencies and deploy config 2; a check baseline 3', () => {
    expect(riskSeverity(['checks and build config'])).toBe(3)
    expect(riskSeverity(['dependencies'])).toBe(2)
    expect(riskSeverity(['checks and build config', 'payments'])).toBe(1)
    expect(riskSeverity(['an area nobody listed'])).toBe(1)
    expect(riskSeverity([])).toBeNull()
  })
})
