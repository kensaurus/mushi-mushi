/**
 * FILE: packages/server/src/__tests__/pr-check-rules.test.ts
 * PURPOSE: The static rules of "Mushi check" (ADR 0116): duplicate sentences,
 *          raw identifiers outside a developer disclosure, two words for one
 *          status, a box in a box, destructive controls that start ticked or
 *          never ask, and code that builds DROP statements for a database. Each
 *          rule has a case that must fire and a near miss that must not.
 *          The Security page's pre-ticked drift choice (2026-12-05) is a fixture.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addedLines,
  factChanges,
  factsIn,
  isBox,
  isRuntimeCode,
  prRuleHits,
  scanMarkup,
  startsChosen,
  type PrCheckFile,
} from '../../supabase/functions/_shared/pr-check-rules.ts'
import { rawIdentifiersIn, sentenceKey as asSentence, splitSentences } from '../../supabase/functions/_shared/comprehension-rules.ts'

/** A file added whole by the PR: every line is new. */
function newFile(filename: string, src: string): PrCheckFile {
  const lines = src.split('\n')
  const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n')
  return { filename, patch, head: src }
}

/** A file where only `addedAt` (1-based) lines are new; the rest is context. */
function editedFile(filename: string, src: string, addedAt: number[]): PrCheckFile {
  const lines = src.split('\n')
  const patch = [`@@ -1,${lines.length - addedAt.length} +1,${lines.length} @@`, ...lines.map((l, i) => (addedAt.includes(i + 1) ? `+${l}` : ` ${l}`))].join('\n')
  return { filename, patch, head: src }
}

const rules = (files: PrCheckFile[]) => prRuleHits(files).hits.map((h) => h.rule)

describe('which files are tests (BL-315)', () => {
  it('is the rule of the risk check, not a copy of it', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/pr-check-rules.ts'), 'utf8')
    expect(src).toContain("import { isTestPath } from './quality-gate-risk.ts'")
    expect(src).not.toContain('__tests__|')
  })

  it('names the same files as the copy did', () => {
    for (const p of ['src/__tests__/a.tsx', 'src/__mocks__/a.ts', 'test/a.ts', 'tests/a.ts', 'E2E/a.ts', 'fixtures/a.ts', 'src/stories/A.tsx', 'src/A.test.tsx', 'src/a.spec.mjs', 'src/A.stories.tsx']) expect(isRuntimeCode(p), p).toBe(false)
    for (const p of ['src/A.tsx', 'src/contest/a.ts', 'src/a.unit.ts', 'src/a.e2e.ts', 'src/latest.ts']) expect(isRuntimeCode(p), p).toBe(true)
  })
})

describe('addedLines', () => {
  it('numbers added lines on the head side across hunks', () => {
    const patch = ['@@ -1,3 +1,4 @@', ' a', '-b', '+B', '+C', ' d', '@@ -10,2 +11,2 @@', ' x', '+y', '\\ No newline at end of file'].join('\n')
    const { added, newSide } = addedLines(patch)
    expect([...added]).toEqual([2, 3, 12])
    expect(newSide.get(4)).toBe('d')
    expect(newSide.get(12)).toBe('y')
  })
})

describe('scanMarkup', () => {
  it('knows which elements enclose a text, and skips comparisons and generics', () => {
    const src = [
      'export function A({ n }: { n: number }) {',
      '  const [s] = useState<Set<string>>(new Set())',
      '  if (n < 3 && n > 1) return null',
      '  return (',
      '    <section className="p-2">',
      "      <p>Hello there, it's fine</p>",
      '      <DeveloperDetails><code>{run.id}</code></DeveloperDetails>',
      '    </section>',
      '  )',
      '}',
    ].join('\n')
    const scan = scanMarkup(src)
    expect(scan.balanced).toBe(true)
    const hello = scan.texts.find((t) => t.kind === 'text' && t.value.startsWith('Hello'))!
    expect(hello.line).toBe(6)
    expect(hello.stack.map((e) => e.name)).toEqual(['section', 'p'])
    const id = scan.texts.find((t) => t.kind === 'expr')!
    expect(id.stack.map((e) => e.name)).toEqual(['section', 'DeveloperDetails', 'code'])
  })

  it('reads JSX inside an expression container and attribute strings', () => {
    const scan = scanMarkup(`const x = ok ? <Badge title="Saved a moment ago">Saved</Badge> : null`)
    expect(scan.texts.some((t) => t.kind === 'attr' && t.attr === 'title' && t.value === 'Saved a moment ago')).toBe(true)
    expect(scan.texts.some((t) => t.kind === 'text' && t.value === 'Saved')).toBe(true)
    expect(scan.balanced).toBe(true)
  })

  it('never reads a <script> body as text', () => {
    const scan = scanMarkup('<template><p>Hi</p></template>\n<script>\nconst fix_attempt_id = 1 < 2\n</script>')
    expect(scan.texts.filter((t) => t.kind === 'text').map((t) => t.value)).toEqual(['Hi'])
  })
})

describe('duplicate-sentence', () => {
  const page = (second: string) => [
    'export function P() {',
    '  return (',
    '    <div>',
    '      <p>The quality gate holds this fix until a person looks.</p>',
    `      <span>${second}</span>`,
    '    </div>',
    '  )',
    '}',
  ].join('\n')

  it('fires when a page says the same sentence twice', () => {
    const hits = prRuleHits([editedFile('src/P.tsx', page('The quality gate holds this fix until a person looks.'), [5])]).hits
    expect(hits.map((h) => h.rule)).toEqual(['duplicate-sentence'])
    expect(hits[0]!.line).toBe(5)
    expect(hits[0]!.message).toContain('also on line 4')
  })

  it('ignores a different sentence, a short label repeated, and a spoken copy in aria-label or sr-only', () => {
    expect(rules([newFile('src/P.tsx', page('A person approved this head an hour ago.'))])).toEqual([])
    expect(rules([newFile('src/P.tsx', '<div><b>Fix it</b><b>Fix it</b></div>')])).toEqual([])
    expect(rules([newFile('src/P.tsx', '<div><p>Nothing in this list needs you right now.</p><button aria-label="Nothing in this list needs you right now.">x</button><span className="sr-only">Nothing in this list needs you right now.</span></div>')])).toEqual([])
  })

  it('allows one sentence in two alternative trees of one component (phone list vs desktop table), not in two components', () => {
    const alt = [
      'export function W({ phone }) {',
      '  if (phone) {',
      '    return (',
      '      <ul><li>No Cursor key and no worker yet, add one.</li></ul>',
      '    )',
      '  }',
      '  return (',
      '    <table><tbody><tr><td>No Cursor key and no worker yet, add one.</td></tr></tbody></table>',
      '  )',
      '}',
    ].join('\n')
    expect(rules([newFile('src/W.tsx', alt)])).toEqual([])
    const two = [
      'export function A() {',
      '  return <p>No Cursor key and no worker yet, add one.</p>',
      '}',
      'export function B() {',
      '  return <p>No Cursor key and no worker yet, add one.</p>',
      '}',
    ].join('\n')
    expect(rules([newFile('src/W.tsx', two)])).toEqual(['duplicate-sentence'])
  })

  it('stays quiet when neither copy was added by this PR', () => {
    expect(rules([editedFile('src/P.tsx', page('The quality gate holds this fix until a person looks.'), [1])])).toEqual([])
  })

  it('reads sentences, not class lists or paths', () => {
    expect(asSentence('flex items-center gap-2 px-3 py-1 text-sm font-medium')).toBeNull()
    expect(asSentence('Save')).toBeNull()
    expect(asSentence('Mushi checks every pull request of this app.')).toBe('mushi checks every pull request of this app')
  })
})

describe('raw-identifier', () => {
  it('fires on an id, snake_case key or API path in visible text, and on {row.id}-style children', () => {
    const src = [
      '<div>',
      '  <p>Run 3f2c1a9e-0b7d-4c1e-9a55-0d9e8a7b6c5d failed</p>',
      '  <p>Rule live_only matched</p>',
      '  <p>Call /v1/admin/fixes to retry</p>',
      '  <span>{f.ruleId}</span>',
      '  <span>{run.headSha.slice(0, 7)}</span>',
      "  <span>{'NO_SERVE_COMMAND'}</span>",
      '</div>',
    ].join('\n')
    const hits = prRuleHits([newFile('src/R.tsx', src)]).hits.filter((h) => h.rule === 'raw-identifier')
    expect(hits.map((h) => h.line)).toEqual([2, 3, 4, 5, 6, 7])
  })

  it('allows ids inside a developer-details disclosure or a code element, and keys used as props', () => {
    const src = [
      '<div>',
      '  <DeveloperDetails><p>Rule live_only, run {run.id}</p></DeveloperDetails>',
      '  <details><summary>Ids</summary>{row.id}</details>',
      '  <p>Run <code>mushi_work</code> on your computer</p>',
      '  <Row key={row.id} id={row.id} label="Working" />',
      "  <p>{t('settings_title')}</p>",
      '  <p>Checked the latest commit just now.</p>',
      '</div>',
    ].join('\n')
    expect(rules([newFile('src/R.tsx', src)])).toEqual([])
  })
})

describe('status-vocabulary', () => {
  it('fires when one status is said two ways in one file', () => {
    const src = [
      "const LABEL = { ok: 'Working', bad: 'Needs attention' }",
      'export const Row = () => <span>Healthy</span>',
    ].join('\n')
    const hits = prRuleHits([editedFile('src/S.tsx', src, [2])]).hits
    expect(hits.map((h) => h.rule)).toEqual(['status-vocabulary'])
    expect(hits[0]!.message).toContain('"Working"')
    expect(hits[0]!.message).toContain('"Healthy"')
  })

  it('allows the five ConnectionStatus words together', () => {
    const src = "const W = ['Working', 'Needs attention', 'Not connected', 'Not checked yet', 'Expires in 3 days']"
    expect(rules([newFile('src/S.tsx', src)])).toEqual([])
  })
})

describe('box-in-box', () => {
  it('fires on a framed div opened inside another framed div', () => {
    const src = [
      'export const C = () => (',
      '  <div className="rounded-md border p-3">',
      '    <div className="rounded border border-edge p-2">inner</div>',
      '  </div>',
      ')',
    ].join('\n')
    expect(rules([editedFile('src/C.tsx', src, [3])])).toEqual(['box-in-box'])
  })

  it('allows a frame inside a plain section, and a rule-only line', () => {
    const src = '<section className="border-t"><div className="rounded-md border p-3">one frame</div><div className="border-b">rule</div></section>'
    expect(rules([newFile('src/C.tsx', src)])).toEqual([])
    expect(isBox({ name: 'div', attrs: ' className="rounded-none border"', line: 1 })).toBe(false)
    expect(isBox({ name: 'ContainedBlock', attrs: ' boxed', line: 1 })).toBe(true)
    // A bordered control with no padding (an input's wrapper, a chip) is not a box.
    expect(isBox({ name: 'div', attrs: ' className="rounded-md border"', line: 1 })).toBe(false)
    expect(isBox({ name: 'div', attrs: ' className="rounded-md border p-3"', line: 1 })).toBe(true)
  })
})

describe('destructive actions', () => {
  it('fires when a remove selection starts ticked', () => {
    const src = [
      'export function Row({ objects }) {',
      '  const [remove, setRemove] = useState<ReadonlySet<string>>(() => new Set(objects.filter((o) => o.remove).map((o) => o.target)))',
      '  const [confirm, setConfirm] = useState(false)',
      '  return <button onClick={() => setConfirm(true)}>Remove selected</button>',
      '}',
    ].join('\n')
    const hits = prRuleHits([newFile('src/D.tsx', src)]).hits
    expect(hits.map((h) => h.rule)).toEqual(['destructive-preselected'])
    expect(hits[0]!.line).toBe(2)
  })

  it('fires on defaultChecked beside a destructive control', () => {
    const src = '<form><input type="checkbox" defaultChecked /><button onClick={confirmDelete}>Delete these</button></form>'
    expect(rules([newFile('src/D.tsx', src)])).toEqual(['destructive-preselected'])
  })

  it('fires when nothing in the file asks before a delete', () => {
    const src = 'export const X = () => <button onClick={() => api.delete(id)}>Delete project</button>'
    expect(rules([newFile('src/D.tsx', src)])).toEqual(['destructive-no-confirm'])
  })

  it('stays quiet for an empty selection with a confirm step, and for non-destructive labels', () => {
    const src = [
      'export function Row() {',
      '  const [remove, setRemove] = useState<ReadonlySet<string>>(new Set())',
      '  const [picked, setPicked] = useState<string[]>([])',
      '  return <><button onClick={() => setConfirmOpen(true)}>Remove selected</button><ConfirmDialog /></>',
      '}',
    ].join('\n')
    expect(rules([newFile('src/D.tsx', src)])).toEqual([])
    expect(rules([newFile('src/D.tsx', '<button>Removed items are kept for 30 days</button>')])).toEqual([])
  })

  it('reads which initial states are chosen', () => {
    expect(startsChosen('true')).toBe(true)
    expect(startsChosen('false')).toBe(false)
    expect(startsChosen('new Set()')).toBe(false)
    expect(startsChosen('() => new Set([])')).toBe(false)
    expect(startsChosen('new Set(ids)')).toBe(true)
    expect(startsChosen("['a']")).toBe(true)
    expect(startsChosen('[]')).toBe(false)
  })

  it('flags code that builds DROP statements to run, but not migrations or comments', () => {
    const code = ['export function sql(o: string) {', "  // 'drop policy' is written below", '  return `drop policy if exists ${o} on public.t;`', '}'].join('\n')
    const hits = prRuleHits([newFile('supabase/functions/_shared/drift-fix.ts', code)]).hits
    expect(hits.map((h) => [h.rule, h.line])).toEqual([['cross-app-ddl', 3]])
    expect(rules([newFile('supabase/migrations/20261205_x.sql', 'drop policy if exists p on t;')])).toEqual([])
    expect(rules([newFile('db/migrations/20261205_drop_old.ts', "export const up = (k) => k.raw('drop table old')")])).toEqual([])
    expect(rules([newFile('src/__tests__/drift.test.ts', "const s = 'drop function f()'")])).toEqual([])
  })

  // Hold sample (lead 2026-12-06): destructive held wrongly 2 times out of 2, both on readers of SQL.
  it('a pattern that detects DROP in SQL it reads builds none (mushi-mushi #1393, #1405)', () => {
    const reader = [
      'export function droppedTables(stmt: string, id: string) {',
      '  const view = new RegExp(`^(?:create (?:or replace )?view|drop view (?:if exists )?) ?(${id})`).exec(stmt)',
      '  const drop = new RegExp(`^drop table (?:if exists )?(${id})`).exec(stmt)',
      "  if (stmt.startsWith('drop table ')) return [drop, view]",
      "  return /^truncate table/i.test(stmt) ? [] : [drop]",
      '}',
    ].join('\n')
    expect(rules([newFile('supabase/functions/_shared/migration-safety.ts', reader)])).toEqual([])
    // Building the same statement to run still fires.
    expect(rules([newFile('supabase/functions/_shared/cleanup.ts', 'export const sql = (t: string) => `drop table if exists ${t};`')])).toEqual(['cross-app-ddl'])
  })
})

describe('what was not read', () => {
  it('lists screen files GitHub sent no diff for', () => {
    const r = prRuleHits([{ filename: 'src/Big.tsx', patch: null, head: null }, { filename: 'README.md', patch: null, head: null }])
    expect(r.unread).toEqual(['src/Big.tsx'])
    expect(r.hits).toEqual([])
  })

  it('falls back to the patch when the head file was not read', () => {
    const patch = ['@@ -1,2 +1,3 @@', ' <div>', '+  <p>{row.id}</p>', ' </div>'].join('\n')
    expect(rules([{ filename: 'src/F.tsx', patch, head: null }])).toEqual(['raw-identifier'])
  })
})

describe('the Security page that shipped pre-ticked drops (2026-12-05)', () => {
  // Copied from apps/admin/src/pages/SecurityPage.tsx at 203a79a3d (FindingRow, "Made outside your migrations").
  const SECURITY_ROW = [
    'function FindingRow({ f, busy }: { f: SecFindingView; busy: boolean }) {',
    "  const objects = f.ruleId === 'live_only' && f.state === 'open' ? driftObjects(f.migration) : []",
    '  const [remove, setRemove] = useState<ReadonlySet<string>>(() => new Set(objects.filter((o) => o.remove).map((o) => o.target)))',
    '  const [confirmFix, setConfirmFix] = useState(false)',
    '  return (',
    '    <li data-testid="security-finding">',
    '      {objects.length > 0 && (',
    '        <fieldset className="mt-2 text-sm" data-testid="security-drift-objects">',
    '          <legend className="text-fg-secondary">Tick any that should not exist. Fix it drops those and writes the rest down as they are live.</legend>',
    '          <ul className="mt-1 flex flex-col">',
    '            {objects.map((o) => (',
    '              <li key={o.target}>',
    '                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">',
    '                  <input',
    '                    type="checkbox"',
    '                    aria-label={`Remove ${o.target}`}',
    '                    checked={remove.has(o.target)}',
    '                    disabled={busy}',
    '                  />',
    '                  <code className="text-xs">{o.target}</code>',
    "                  <Badge tone={remove.has(o.target) ? 'warn' : 'neutral'}>{remove.has(o.target) ? 'Remove' : 'Keep'}</Badge>",
    '                </label>',
    '              </li>',
    '            ))}',
    '          </ul>',
    '        </fieldset>',
    '      )}',
    '    </li>',
    '  )',
    '}',
  ].join('\n')

  it('holds it as a destructive selection that starts ticked', () => {
    const hits = prRuleHits([newFile('apps/admin/src/pages/SecurityPage.tsx', SECURITY_ROW)]).hits
    expect(hits.map((h) => h.rule)).toEqual(['destructive-preselected'])
    expect(hits[0]!.line).toBe(3)
    expect(hits[0]!.message).toContain('starts ticked (remove)')
  })

  it('passes once the selection starts empty', () => {
    const fixed = SECURITY_ROW.replace('() => new Set(objects.filter((o) => o.remove).map((o) => o.target))', '() => new Set<string>()')
    expect(rules([newFile('apps/admin/src/pages/SecurityPage.tsx', fixed)])).toEqual([])
  })
})

describe('content facts (ADR 0116)', () => {
  const edit = (filename: string, minus: string[], plus: string[]) => ({
    filename,
    head: null,
    patch: [`@@ -1,${minus.length} +1,${plus.length} @@`, ...minus.map((l) => `-${l}`), ...plus.map((l) => `+${l}`)].join('\n'),
  })

  it('reads money, percentages, dates, hours and amounts with a unit', () => {
    expect(factsIn('Pro is $9/month, 20% off, open 9:00 to 17:00 on Dec 24, 30 days trial, 3 seats, 月額980円')).toEqual(['$9/month', '980円', '20%', 'dec24', '9:00', '17:00', '30days', '3seats'])
    expect(factsIn('Save your changes')).toEqual([])
  })

  it('reads a Thai date, short or in full', () => {
    expect(factsIn('อัปเดตล่าสุด 22 ต.ค. 2026')).toEqual(['22ต.ค.2026'])
    expect(factsIn('เริ่ม 1 มกราคม พ.ศ. 2569')).toEqual(['1มกราคมพ.ศ.2569'])
    expect(factsIn('เปิดตัว พ.ย. 2026')).toEqual(['พ.ย.2026'])
    // A month with no day and no year says no date.
    expect(factsIn('พบกันเดือนตุลาคม')).toEqual([])
    const [c] = factChanges([edit('src/i18n/locales/th.json', ['  "updated": "อัปเดตล่าสุด 22 ต.ค. 2026",'], ['  "updated": "อัปเดตล่าสุด 23 ธ.ค. 2026",'])])
    expect(c).toMatchObject({ why: 'copy', facts: { removed: ['22ต.ค.2026'], added: ['23ธ.ค.2026'] } })
  })

  it('a year that alone changes after "8 December" is a changed date', () => {
    expect(factsIn('Checked on 8 December 2026')).toEqual(['8december2026'])
    expect(factChanges([edit('locales/en/common.json', ['  "until": "Free until 8 December 2026"'], ['  "until": "Free until 8 December 2027"'])])).toHaveLength(1)
  })

  it('holds a changed price in copy, with the line before and after', () => {
    const [c] = factChanges([edit('locales/en/common.json', ['  "pro": "Pro, $9 a month"'], ['  "pro": "Pro, $12 a month"'])])
    expect(c).toMatchObject({ file: 'locales/en/common.json', line: 1, before: '"pro": "Pro, $9 a month"', after: '"pro": "Pro, $12 a month"', facts: { removed: ['$9'], added: ['$12'] }, why: 'copy' })
  })

  it('holds a changed duration or hours in screen code, but not new copy or wording', () => {
    expect(factChanges([edit('src/Refund.tsx', ['<p>Cancel within 14 days for a refund</p>'], ['<p>Cancel within 30 days for a refund</p>'])])).toHaveLength(1)
    expect(factChanges([edit('src/Shop.tsx', ['<p>Open 9:00 to 17:00</p>'], ['<p>Open 10:00 to 17:00</p>'])])).toHaveLength(1)
    expect(factChanges([edit('src/Hello.tsx', ['<p>Hello there</p>'], ['<p>Hello friend</p>'])])).toEqual([])
    // A fact added where there was none in screen code is new copy, not a changed fact.
    expect(factChanges([edit('src/Hint.tsx', ['<p>Keep going</p>'], ['<p>Keep going for 3 days</p>'])])).toEqual([])
    // The same fact written back is no change.
    expect(factChanges([edit('src/Price.tsx', ['<p>Only $9</p>'], ['<p className="x">Only $9</p>'])])).toEqual([])
  })

  it('holds any change of legal or tax text, and any changed number in plan or limit configuration', () => {
    expect(factChanges([edit('app/legal/terms.mdx', ['We may change these terms.'], ['We may change these terms at any time.'])])[0]).toMatchObject({ why: 'legal' })
    expect(factChanges([edit('src/config/plans.ts', ['  free: { reports: 50 },'], ['  free: { reports: 500 },'])])[0]).toMatchObject({ why: 'plan', facts: { removed: ['50'], added: ['500'] } })
    expect(factChanges([edit('src/config/plans.ts', ['  free: { label: "Free" },'], ['  free: { label: "Starter" },'])])).toEqual([])
  })

  it('a code file with a legal-sounding name is not legal text (SBC #1442: a new nav component)', () => {
    const header = ['/**', ' * FILE: src/features/public-docs/components/legal-section-nav.tsx', ...Array.from({ length: 16 }, (_, i) => ` * line ${i}`), ' * Example: "プライバシーポリシーの目次".', ' */']
    const body = [
      'import { extractToc } from "../utils/extract-toc"',
      '',
      'interface LegalSectionNavProps {',
      '  source: string',
      '  /** Accessible name, e.g. "プライバシーポリシーの目次". */',
      '  label: string',
      '}',
      '',
      'export function LegalSectionNav({ source, label }: LegalSectionNavProps) {',
      '  const items = extractToc(source, { minDepth: 2, maxDepth: 2 })',
      '  return <nav aria-label={label}><p>目次</p>{items.length}</nav>',
      '}',
    ]
    const lines = [...header, ...body]
    const newFile = {
      filename: 'src/features/public-docs/components/legal-section-nav.tsx',
      head: null,
      patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n'),
    }
    expect(factChanges([newFile])).toEqual([])
    // Legal wording in a content file still holds on any change, and a rate that changes in a
    // legal-named module still holds.
    expect(factChanges([edit('src/content/legal/privacy.mdx', ['We keep logs for a while.'], ['We keep logs for longer.'])])[0]).toMatchObject({ why: 'legal' })
    expect(factChanges([edit('src/tax/rates.ts', ['export const VAT = 0.1'], ['export const VAT = 0.08'])])[0]).toMatchObject({ why: 'legal' })
    expect(factChanges([edit('src/legal-section-nav.tsx', ['import { a } from "./a"'], ['import { a, b } from "./a"'])])).toEqual([])
  })

  it('never reads tests or code comments as facts', () => {
    expect(factChanges([edit('src/__tests__/price.test.ts', ["expect(p).toBe('$9')"], ["expect(p).toBe('$12')"])])).toEqual([])
    expect(factChanges([edit('src/Price.tsx', ['// was $9 until 2026-01-01'], ['// was $12 until 2026-02-01'])])).toEqual([])
  })

  // Five lines of one pull request were held as facts and none was text a person reads.
  describe('numbers in styling and calculations', () => {
    it('a gradient in a style object, removed or replaced, is not a fact', () => {
      expect(factChanges([edit('src/End.tsx', ['  background: "radial-gradient(ellipse at center, var(--surface) 0%, var(--bg) 70%)",'], ['<div className="column">'])])).toEqual([])
      expect(factChanges([edit('src/Start.tsx', ['  background: `linear-gradient(135deg, ${accent}33 0%, transparent 60%)`,'], [])])).toEqual([])
      expect(factChanges([edit('src/Arena.tsx', ['  backgroundImage: "radial-gradient(ellipse at 50% 30%, color-mix(in oklab, var(--ink) 25%, transparent) 0%, transparent 60%)",'], ['  style={ARENA}'])])).toEqual([])
    })

    it('a number before a comma and a name that is also a unit is a calculation', () => {
      expect(factChanges([edit('src/Growth.tsx', ['  const last = start * Math.pow(1 + (rate - growth) / 100, years);'], ['  }, [start, rate, growth, years, t]);'])])).toEqual([])
      expect(factsIn('Math.pow(1 + r / 100, years)')).toEqual([])
      expect(factsIn('Up to 5,000 users, 1.5 years')).toEqual(['5,000users', '1.5years'])
    })

    it('a corner radius, a slide offset, keyframes, class values in brackets and an HTML comment are not facts', () => {
      const gone = (filename: string, line: string) => factChanges([edit(filename, [line], ['<p>Hello</p>'])])
      expect(gone('src/Dot.tsx', '  borderRadius: "50%",')).toEqual([])
      expect(gone('src/Card.tsx', '  initial={{ x: "-100%" }}')).toEqual([])
      expect(gone('src/Error.tsx', '  @keyframes float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }')).toEqual([])
      expect(gone('src/Pop.tsx', '  "fixed inset-x-0 top-[22%] z-(--z-toast) flex",')).toEqual([])
      expect(gone('src/index.html', '  <!-- The new logo (2026-12-03) -->')).toEqual([])
    })

    it('a percentage in a sentence stays a fact, also right before a value in braces', () => {
      const gone = (line: string) => factChanges([edit('src/Card.tsx', [line], ['<p>Hello</p>'])]).flatMap((c) => c.facts.removed)
      expect(gone('  <p>Save 50% {plan.name} today</p>')).toEqual(['50%'])
      expect(gone('  <p>You keep 80% {t("ofIt")}</p>')).toEqual(['80%'])
      expect(gone('  <p>{count} of 40% {unit}</p>')).toEqual(['40%'])
      expect(gone('  <p>{name}50% {plan.name}</p>')).toEqual(['50%'])
      expect(gone('  const line = `Save 50% ${plan.name} today`')).toEqual(['50%'])
      expect(gone('  const line = `Save 50% {name} today`')).toEqual(['50%'])
      // A changed discount beside a value is seen.
      expect(factChanges([edit('src/Card.tsx', ['  <p>Save 50% {plan.name}</p>'], ['  <p>Save 20% {plan.name}</p>'])])).toHaveLength(1)
      // Real steps, on one line or on their own.
      expect(gone('  const css = `@keyframes x { 0% { opacity: 0 } 33.3%, 66% { margin-top: 2px } 100% { opacity: 1 } }`')).toEqual([])
      expect(gone('  0%, 100% {')).toEqual([])
      expect(gone('  50% { opacity: 1 }')).toEqual([])
    })

    it('"per person" is a unit, not an amount', () => {
      expect(factsIn('1人あたり医療費（米ドル）')).toEqual([])
      expect(factsIn('読み取り1回につき1枚')).toEqual(['1回'])
      expect(factsIn('パートナー1人まで、最大5人')).toEqual(['1人', '5人'])
      expect(factsIn('10人あたり')).toEqual(['10人'])
    })

    it('a new line is never shown beside an unrelated old one', () => {
      const [c] = factChanges([edit('src/locales/en/shop.json', ['  "norway": "Norway"'], ['  "norway": "Norway",', '  "trash": "Kept for 30 days"'])])
      expect(c).toMatchObject({ before: '(nothing)', after: '"trash": "Kept for 30 days"' })
      // The old text of the same key, or one that shares words with it, stays beside it.
      const [same] = factChanges([edit('src/locales/en/shop.json', ['  "trash": "In the bin"'], ['  "trash": "Kept for 30 days"'])])
      expect(same).toMatchObject({ before: '"trash": "In the bin"' })
      const [near] = factChanges([edit('content/en/guide.md', ['Deleted files stay in Trash.'], ['Deleted files stay in Trash for 30 days.'])])
      expect(near).toMatchObject({ before: 'Deleted files stay in Trash.' })
    })

    it('text on the same kind of line is still read', () => {
      const held = (filename: string, a: string, b: string) => expect(factChanges([edit(filename, [a], [b])]), a).toHaveLength(1)
      held('src/Sale.tsx', '<p style={{ background: "linear-gradient(90deg, red 0%, blue 60%)" }}>20% off</p>', '<p style={{ background: "linear-gradient(90deg, red 0%, blue 60%)" }}>30% off</p>')
      held('src/Growth.tsx', '  text: `After ${n}: 100 years of growth`,', '  text: `After ${n}: 50 years of growth`,')
      held('src/Badge.tsx', '  <Badge className="top-[22%]" label="Save 20%" />', '  <Badge className="top-[22%]" label="Save 25%" />')
      held('src/index.html', '<!-- price --><p>Only $9</p>', '<!-- price --><p>Only $12</p>')
    })
  })

  // Lead ruling 2026-12-05 (signal audit #3): a routine "last updated" bump is information, an import is code.
  describe('date stamps and imports in content files', () => {
    const manifest = 'src/content/public-docs/manifest.ts'
    const head = '2026-12-05T09:12:00Z'

    it("a lastUpdated key moved to the head commit's day is a routine bump, never a hold", () => {
      const [c, ...rest] = factChanges([edit(manifest, ['    lastUpdated: "2026-11-10",'], ['    lastUpdated: "2026-12-05",'])], { headDate: head })
      expect(rest).toEqual([])
      expect(c).toMatchObject({ auto: true, facts: { removed: ['2026-11-10'], added: ['2026-12-05'] } })
    })

    it('the same key set 30 days away from the head commit still holds', () => {
      const [c] = factChanges([edit(manifest, ['    lastUpdated: "2026-10-01",'], ['    lastUpdated: "2026-11-05",'])], { headDate: head })
      expect(c).toBeDefined()
      expect(c!.auto).toBeUndefined()
    })

    it('a date stamp with a price changed on the same line still holds', () => {
      const [c] = factChanges([edit(manifest, ['    lastUpdated: "2026-11-10", price: "¥900",'], ['    lastUpdated: "2026-12-05", price: "¥980",'])], { headDate: head })
      expect(c).toBeDefined()
      expect(c!.auto).toBeUndefined()
      expect(c!.facts.added).toContain('¥980')
    })

    it("without the head commit's date, every date change holds as before", () => {
      const [c] = factChanges([edit(manifest, ['    lastUpdated: "2026-11-10",'], ['    lastUpdated: "2026-12-05",'])])
      expect(c).toBeDefined()
      expect(c!.auto).toBeUndefined()
    })

    it('an import or export-from line is code, never copy', () => {
      expect(factChanges([edit(manifest, [], ['import { extractToc } from "../utils/extract-toc-2026-12-05"'])], { headDate: head })).toEqual([])
      expect(factChanges([edit(manifest, [], ['export { toc } from "./toc-30-days"'])])).toEqual([])
      // A copy key that only starts with "import" is still copy.
      expect(factChanges([edit('locales/en/common.json', ['  "important": "Free for 14 days"'], ['  "important": "Free for 30 days"'])])).toHaveLength(1)
    })
  })

  // Hold sample (lead 2026-12-06): 9 of 19 facts holds were wrong. Each case is the shape of one.
  describe('false holds from the hold sample', () => {
    const file = (filename: string, patch: string[]) => ({ filename, head: null, patch: patch.join('\n') })

    it('a fact inside a block comment, carried over lines, is not copy (yen-yen #701, tsumagoi #1509)', () => {
      expect(factChanges([file('app/receipts/upload.tsx', [
        '@@ -165,6 +165,5 @@',
        '       {/* The add row used to show a camera',
        '-         (walk 2026-11-20): the row shows a receipt icon instead. */}',
        "+         now shows a receipt icon. */}",
        '       <Button',
        "-        title={t('add.title')}",
        "+        label={t('add.button')}",
      ])])).toEqual([])
      expect(factChanges([edit('src/locales/en/app.ts', ['  title: "Plans",'], ['  title: "Plans", /* since 2026-12-01 */'])])).toEqual([])
      expect(factChanges([edit('src/BookingCalendar.tsx', ['{/* The native pointer (2026-09-27): picking a day */}'], ["{/* The grid takes the browser's own pointer (ADR 0199) */}"])])).toEqual([])
    })

    it('class names and colour functions are styling, not facts (mushi-mushi #1405, yen-yen #692)', () => {
      expect(factChanges([edit('src/components/Layout.tsx', ['  className="h-8 w-8 min-[1400px]:w-auto min-[1400px]:px-2"'], ['  className="h-8 w-8"'])])).toEqual([])
      expect(factChanges([edit('src/components/Bar.tsx', ['  backgroundColor: `hsla(${hue(s.currency)}, 45%, 48%, 0.85)`,'], ['  backgroundColor: colorOf(s.currency),'])])).toEqual([])
      // Copy that says a duration still counts.
      expect(factChanges([edit('src/components/Bar.tsx', ['  <p>Wait 8 min</p>'], ['  <p>Wait</p>'])])[0]).toBeDefined()
    })

    it('a link or bold around the same words, or an id on a heading, is not a legal change (SBC #1445, twm #506)', () => {
      expect(factChanges([edit('src/content/public-docs/legal-data-flow.md', ['**Settings → AI** lets you choose what is sent.'], ['[Settings → AI](/settings?tab=ai) lets you choose what is sent.'])])).toEqual([])
      expect(factChanges([edit('public/terms.html', ['<h2>Contact</h2>'], ['<h2 id="contact">Contact</h2>'])])).toEqual([])
      // A paragraph moved word for word from one legal page to another is not a change.
      const para = 'We keep backups for thirty days and then delete them for good.'
      expect(factChanges([edit('src/content/legal/privacy.md', [para, 'Old.'], ['Old.']), edit('src/content/legal/retention.md', ['Intro.'], ['Intro.', para])])).toEqual([])
      // Changed words in legal text still hold.
      expect(factChanges([edit('public/terms.html', ['<h2>Contact</h2>'], ['<h2>Contact us by post</h2>'])])[0]).toMatchObject({ why: 'legal' })
    })

    it('a table of values moved and reformatted, or a fact moved to a locale file, is not a change (yen-yen #702, #692)', () => {
      const index = file('functions/parse/index.ts', ['@@ -10,6 +10,1 @@', '-const TIER_RANK: Record<Plan, number> = {', '-  free: 1,', '-  pro: 2,', '-  team: 4,', '-}', ' export {}'])
      const plan = file('functions/parse/plan.ts', ['@@ -0,0 +1,1 @@', '+const TIER_RANK: Record<Plan, number> = { free: 1, pro: 2, team: 4 }'])
      expect(factChanges([index, plan])).toEqual([])
      expect(factChanges([plan])[0]).toMatchObject({ why: 'plan' })
      const auth = edit('apps/mobile/app/auth/index.tsx', ["      return 'Wait about 1 minute before asking for another link.'"], ["      return t('auth.errors.cooldown')"])
      const locale = file('apps/mobile/locales/en/auth.json', ['@@ -3,0 +3,1 @@', '+    "cooldown": "Wait about 1 minute before asking for another link."'])
      expect(factChanges([auth, locale])).toEqual([])
      // The same sentence already in the locale file, unchanged beside this edit: nothing is lost (yen-yen #692).
      const kept = file('apps/mobile/locales/en/auth.json', ['@@ -3,2 +3,3 @@', '     "cooldown": "Wait about 1 minute before asking for another link.",', '+    "sent": "Check your inbox.",', '     "other": "x"'])
      expect(factChanges([auth, kept])).toEqual([])
      expect(factChanges([auth])[0]).toBeDefined()
      // A price swapped between two tiers in one change is two changes, never a move.
      const tiers = edit('src/locales/en/pricing.json', ['  "pro": "$9 a month",', '  "team": "$12 a month"'], ['  "pro": "$12 a month",', '  "team": "$9 a month"'])
      expect(factChanges([tiers]).length).toBeGreaterThan(0)
      const split = [edit('src/locales/en/pro.json', ['  "price": "$9 a month"'], ['  "price": "$12 a month"']), edit('src/locales/en/team.json', ['  "price": "$12 a month"'], ['  "price": "$9 a month"'])]
      expect(factChanges(split).map((c) => c.file).sort()).toEqual(['src/locales/en/pro.json', 'src/locales/en/team.json'])
      const pro = edit('src/components/ProCard.tsx', ["  <Price label='$9 a month' />"], ["  <Price label='$12 a month' />"])
      const team = edit('src/components/TeamCard.tsx', ["  <Price label='$12 a month' />"], ["  <Price label='$9 a month' />"])
      expect(factChanges([pro, team]).map((c) => c.file).sort()).toEqual(['src/components/ProCard.tsx', 'src/components/TeamCard.tsx'])
      // The same swap when the lines differ in more than the price: a short price string never travels as a sentence.
      const proTier = edit('src/components/ProCard.tsx', ["  <Price label='$9 a month' tier=\"pro\" />"], ["  <Price label='$12 a month' tier=\"pro\" />"])
      const teamTier = edit('src/components/TeamCard.tsx', ["  <Price label='$12 a month' tier=\"team\" />"], ["  <Price label='$9 a month' tier=\"team\" />"])
      expect(factChanges([proTier, teamTier]).map((c) => c.file).sort()).toEqual(['src/components/ProCard.tsx', 'src/components/TeamCard.tsx'])
      // A value moves only with its own key: `reports: 100` is not `limit: 100` moved.
      const plans = edit('src/plans.ts', ['export const LIMITS = { reports: 50 }'], ['export const LIMITS = { reports: 100 }'])
      const limits = edit('src/limits.ts', ['export const OTHER = { limit: 100 }'], ['export const OTHER = { uploads: 50 }'])
      expect(factChanges([plans, limits]).some((c) => c.file === 'src/plans.ts')).toBe(true)
    })

    it('arithmetic in a plan file and a vendored copy are not plan facts (glot.it #1708)', () => {
      expect(factChanges([edit('supabase/functions/_shared/pricing/cost.ts', ['  return (usage.input ?? 0) + 5'], ['  return (usage.input ?? 0) * 60 + 1000'])])).toEqual([])
      const vendored = file('supabase/functions/_shared/spine/price.ts', ['@@ -0,0 +1,4 @@', '+/**', '+ * SOURCE: the shared spine. A sync script vendors it byte for byte; never edit a vendored copy.', '+ */', '+export const PRO_PRICE = { usd: 9 }'])
      expect(factChanges([vendored])).toEqual([])
      // A limit a plan sets still holds, even when an unrelated line elsewhere in the change uses the same number.
      expect(factChanges([edit('src/plans.ts', ['  reports: 50,'], ['  reports: 100,'])])[0]).toMatchObject({ why: 'plan' })
      expect(factChanges([edit('src/plans.ts', ['  reports: 50,'], ['  reports: 100,']), edit('src/limits.ts', ['  limit: 100,'], ['  uploads: 50,'])]).some((c) => c.file === 'src/plans.ts')).toBe(true)
      // A generated price file is where prices live: it is read.
      const generated = file('src/generated/plans.ts', ['@@ -1,3 +1,3 @@', ' // Generated by scripts/gen-plans.mjs. Do not edit.', '-export const PRO = { usd: 9 }', '+export const PRO = { usd: 12 }'])
      expect(factChanges([generated])[0]).toMatchObject({ why: 'plan' })
    })

    // #1411 (pr_checks 89e8f1d0): 4 of 9 facts were CSS values.
    // Re-sample of 41 holds (lead 2026-12-07): facts were right 11 of 15 times.
    it("an i18n plural form's own number is grammar, not a fact (yen-yen #698, help-her-take-photo #434)", () => {
      expect(factChanges([edit('src/i18n/home.ja.ts', ["  receiptsReady_other: '添付待ちのレシート {{count}}件',"], ["  receiptsReady_other: '添付待ちのレシート {{count}}件',", "  receiptsReady_one: '添付待ちのレシート 1件',"])])).toEqual([])
      expect(factChanges([edit('src/i18n/peopleCopy.ts', ['  shotTogether: "{n} photos together",'], ['  shotTogether: "{n} photos together",', "  shotTogetherOne: 'Shot together 1 time',"])])).toEqual([])
      // A plural key with a different number, or any other key, still says a fact.
      expect(factChanges([edit('src/i18n/plans.ts', ['  seats_one: "1 seat included",'], ['  seats_one: "3 seats included",'])])[0]).toBeDefined()
    })

    it('a digit inside a name (FSRS-6, GPT-4) is not an amount (glot.it #1710)', () => {
      expect(factChanges([edit('app/features/landing.tsx', ['  Visual pitch training, FSRS-6 word bank, AI chat,'], ['  Visual pitch training, a word bank that brings each word back (FSRS-6),'])])).toEqual([])
      expect(factChanges([edit('src/locales/en/app.json', ['  "model": "Runs on GPT-4 users love"'], ['  "model": "Runs on our model"'])])).toEqual([])
      expect(factChanges([edit('src/locales/en/app.json', ['  "trial": "Free for 6 weeks"'], ['  "trial": "Free for a while"'])])[0]).toBeDefined()
    })

    it('a unit word put on the same number is not a change (yen-yen #704)', () => {
      expect(factChanges([edit('src/i18n/en.ts', ["  shortCount: '{{count}}/7',"], ["  shortCount: '{{count}}/7 days',"])])).toEqual([])
      // A different number with a unit is a change.
      expect(factChanges([edit('src/i18n/en.ts', ["  shortCount: '{{count}}/7',"], ["  shortCount: '{{count}}/14 days',"])])[0]).toBeDefined()
    })

    it('a style value given as an expression, and a local let in a plan-named file, are not facts (help-her-take-photo #434, yen-yen #705)', () => {
      expect(factChanges([edit('app/event/album.tsx', ["  <View style={[styles.cell, { width: columns === 3 ? '33.333%' : '50%' }]}>"], ['  <View style={[styles.cell, { width: `${100 / columns}%` }]}>'])])).toEqual([])
      expect(factChanges([edit('apps/mobile/lib/plan-bills-ahead.ts', ['  let sum = 0'], ['  let total = 1'])])).toEqual([])
      // An exported constant in a plan file still is.
      expect(factChanges([edit('src/plans.ts', ['export const MAX_SEATS = 5'], ['export const MAX_SEATS = 8'])])[0]).toMatchObject({ why: 'plan' })
    })

    it('positions, transforms and SVG geometry are styling, not facts (mushi-mushi #1411)', () => {
      expect(factChanges([edit('src/components/billing/UsageBar.tsx', ["        style={{ left: '80%' }}"], ['        style={{ left: pct }}'])])).toEqual([])
      expect(factChanges([edit('src/components/flow/Edge.tsx', ['  <stop offset="0%" stopColor={src} />', '  <stop offset="100%" stopColor={dst} />'], ['  <stop stopColor={src} />'])])).toEqual([])
      expect(factChanges([edit('src/components/flow/Inspector.tsx', ["    transform: 'translate(-50%, calc(-100% - 8px))',", "    left: '42%',"], ['    transform: undefined,'])])).toEqual([])
      expect(factChanges([edit('src/components/flow/Node.tsx', ['  <g transform="translate(-50% -50%) scale(1.5)">'], ['  <g>'])])).toEqual([])
      // A percentage in words is still a fact.
      expect(factChanges([edit('src/pages/Health.tsx', ['  <p>Error rate above 5%</p>'], ['  <p>Error rate above the limit</p>'])])[0]).toBeDefined()
    })

    it('copy in a screen file the change deletes whole is marked as deleted with it; legal and plan files are not', () => {
      const gone = (filename: string, line: string) => ({ filename, head: null, status: 'removed', patch: `@@ -1,1 +0,0 @@\n-${line}` })
      expect(factChanges([gone('src/components/StageDrawer.tsx', '  <p>No health checks in the last 14 days.</p>')])[0]).toMatchObject({ deletedFile: true })
      expect(factChanges([gone('src/content/legal/terms.md', 'Fees are $9 a month.')])[0]!.deletedFile).toBeUndefined()
      // Without GitHub's status, a patch that leaves nothing on the new side is a deletion too.
      expect(factChanges([{ ...gone('src/components/StageDrawer.tsx', '  <p>Wait 14 days.</p>'), status: undefined }])[0]).toMatchObject({ deletedFile: true })
    })

    // mushi-mushi #1411's three remaining holds: panels removed whole from files the change keeps.
    describe('a JSX block or component removed whole from a kept file', () => {
      // Only removed lines, between kept lines: the run a reviewer sees as one cut.
      const cut = (filename: string, lines: string[], plus: string[] = []) => ({
        filename,
        head: null,
        status: 'modified',
        patch: [`@@ -10,${lines.length + 2} +10,${plus.length + 2} @@`, '         )}', ...lines.map((l) => `-${l}`), ...plus.map((l) => `+${l}`), '         <div className="mt-auto">'].join('\n'),
      })
      const spendPanel = [
        '        {showSpend && (',
        '          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-2xs text-fg-muted">',
        '            <dt>Mushi Mushi AI spend (30 days)</dt>',
        '            <dd className="text-right text-fg">{spendText(card)}</dd>',
        '            <dt>Monthly AI budget</dt>',
        '            <dd className="text-right text-fg">{budgetText(card)}</dd>',
        '          </dl>',
        '        )}',
        '',
      ]
      const heroPanel = [
        "      {activeTab === 'overview' && !ux.hideOverviewChrome && (",
        '        <>',
        '          <PageHero',
        '            scope="health"',
        '            decide={{',
        '              evidence: {',
        '                whyNow: stats.redCount > 0',
        "                  ? `${stats.redCount} red probe${stats.redCount === 1 ? '' : 's'} are blocking the pipeline — error rate ${errorPct}% exceeds the 5% threshold.`",
        '                  : `Pipeline is nominal: ${errorPct}% errors.`,',
        '              },',
        '            }}',
        '          />',
        '        </>',
        '      )}',
      ]
      const funnelPanel = [
        // Brackets in comments do not count (this one never closes).
        '      {/* Explainer diagram: the four stages of the',
        '          loop they enter (plan, do, check, act. */}',
        '      {!ux.hideOverviewChrome ? (',
        '      <section aria-label="What the loop does" className="space-y-2">',
        '        <details className="rounded-lg border">',
        '          <summary className="cursor-pointer list-none px-4 py-3">',
        '            Setup funnel (last 7 days) ▸',
        '          </summary>',
        '          // one row per event (see setup_funnel_events',
        "          {([{ key: 'cli_key_minted', label: 'Key minted' }] as const).map(({ key, label }) => {",
        '            const count = (stats.funnelCounts as Record<string, number>)[key] ?? 0',
        '            return <span key={key}>{label}: {count}</span>',
        '          })}',
        '        </details>',
        '        <span',
        '          aria-hidden',
        '          className="h-1.5 w-1.5 rounded-full"',
        '        />',
        '      </section>',
        '      ) : null}',
      ]

      it('marks the copy inside as removed with its panel: the spend list, the hero, the funnel', () => {
        expect(factChanges([cut('apps/admin/src/components/portfolio/PortfolioCardTile.tsx', spendPanel)])[0]).toMatchObject({ deletedBlock: true, facts: { removed: ['30days'] } })
        expect(factChanges([cut('apps/admin/src/pages/HealthPage.tsx', heroPanel)])[0]).toMatchObject({ deletedBlock: true, facts: { removed: ['5%'] } })
        expect(factChanges([cut('apps/admin/src/pages/OnboardingPage.tsx', funnelPanel)])[0]).toMatchObject({ deletedBlock: true, facts: { removed: ['7days'] } })
        // A whole component removed from a kept file is the same. A bracket inside a string, or an
        // apostrophe inside a word, does not unbalance it.
        const component = ['function SpendNote() {', '  return (', '    <p title="1) spend">Don\'t wait 30 days (it\'s fine).</p>', '  )', '}']
        expect(factChanges([cut('src/components/Spend.tsx', component)])[0]).toMatchObject({ deletedBlock: true })
      })

      it('a fact edited in a block that stays still holds', () => {
        const edited = factChanges([edit('apps/admin/src/components/portfolio/PortfolioCardTile.tsx', ['            <dt>Mushi Mushi AI spend (30 days)</dt>'], ['            <dt>Mushi Mushi AI spend (7 days)</dt>'])])[0]
        expect(edited).toBeDefined()
        expect(edited!.deletedBlock).toBeUndefined()
        // The panel removed but a line written in its place: an edit, not a removal.
        const replaced = factChanges([cut('src/pages/Health.tsx', spendPanel, ['        <p>Spend over the last 7 days</p>'])])[0]
        expect(replaced).toBeDefined()
        expect(replaced!.deletedBlock).toBeUndefined()
      })

      // The panel extracted into its own component with its number changed on the way: the same
      // words with another fact, written elsewhere in the change. An edit, not a removal.
      it('a panel or file moved elsewhere with a fact changed still holds; moved as it was, a note', () => {
        const added = (filename: string, lines: string[]) => ({ filename, head: null, status: 'added', patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n') })
        const tile = 'apps/admin/src/components/portfolio/PortfolioCardTile.tsx'
        const ofTile = (changes: ReturnType<typeof factChanges>) => changes.find((c) => c.file === tile)
        // Restyled on the way too: markup is not wording.
        const movedEdited = ofTile(factChanges([cut(tile, spendPanel), added('apps/admin/src/components/portfolio/SpendPanel.tsx', spendPanel.map((l) => l.replace('30 days', '7 days').replace('<dt>', '<dt className="font-medium">')))]))
        expect(movedEdited).toMatchObject({ facts: { removed: ['30days'] } })
        expect(movedEdited!.deletedBlock).toBeUndefined()
        expect(ofTile(factChanges([cut(tile, spendPanel), added('apps/admin/src/components/portfolio/SpendPanel.tsx', spendPanel)]))).toMatchObject({ deletedBlock: true })
        // A file deleted whole and written back under another name with a changed number is the same.
        const gone = { filename: 'src/components/StageDrawer.tsx', head: null, status: 'removed', patch: '@@ -1,1 +0,0 @@\n-  <p>Wait 14 days.</p>' }
        const drawer = (line: string) => factChanges([gone, added('src/components/Drawer.tsx', [line])]).find((c) => c.file === gone.filename)
        expect(drawer('  <p>Wait 7 days.</p>')).toBeDefined()
        expect(drawer('  <p>Wait 7 days.</p>')!.deletedFile).toBeUndefined()
        expect(drawer('  <p>Wait 14 days.</p>')).toMatchObject({ deletedFile: true })
      })

      it('a cut that is not whole JSX still holds: half a block, one line, data rows, a locale block', () => {
        // The opening of the list goes but its close stays: the block is kept, its rows changed.
        expect(factChanges([cut('src/pages/Tile.tsx', spendPanel.slice(0, 4))])[0]!.deletedBlock).toBeUndefined()
        // Whole elements, but the condition around them stays open (its close is kept).
        expect(factChanges([cut('src/pages/Tile.tsx', ['        {showSpend && (', '          <p>Spend (30 days)</p>', '          <p>Budget</p>'])])[0]!.deletedBlock).toBeUndefined()
        // Brackets that balance, but a wrapper element whose close is kept.
        expect(factChanges([cut('src/pages/Tile.tsx', ['        <section>', '          <p>Spend (30 days)</p>', '          <p>Budget</p>'])])[0]!.deletedBlock).toBeUndefined()
        // The end of one block and the start of the next: it closes what it did not open.
        expect(factChanges([cut('src/pages/Tile.tsx', ['        )}', '        {other && (', '          <p>Wait 30 days</p>'])])[0]!.deletedBlock).toBeUndefined()
        expect(factChanges([cut('src/pages/Tile.tsx', ['          </dl>', '          <dl>', '            <dt>Wait 30 days</dt>'])])[0]!.deletedBlock).toBeUndefined()
        // One element alone is a line taken out of a block that stays.
        expect(factChanges([cut('src/pages/Tile.tsx', ['            <dt>Refunds within 30 days</dt>'])])[0]!.deletedBlock).toBeUndefined()
        // Rows of data, not JSX: a plan's values, held as before.
        const rows = ["  { label: 'Trial', value: '14 days' },", "  { label: 'Refunds', value: '30 days' },", "  { label: 'Seats', value: '5 seats' },"]
        expect(factChanges([cut('src/pages/Pricing.tsx', rows)])[0]!.deletedBlock).toBeUndefined()
        // Copy files are not screens: a locale block removed whole still holds.
        const locale = ['  "spend": {', '    "title": "AI spend (30 days)",', '    "budget": "Monthly budget"', '  },']
        expect(factChanges([cut('src/locales/en/app.json', locale)])[0]!.deletedBlock).toBeUndefined()
        // Nor is a content page: a JSX callout cut whole from MDX copy is the page's words changing.
        expect(factChanges([cut('src/content/pricing.mdx', ['<Callout>', '  Refunds within 30 days.', '</Callout>'])])[0]!.deletedBlock).toBeUndefined()
      })
    })

    it('the example shown is the strongest pair, legal before copy', () => {
      const copy = edit('src/locales/en/app.json', ['  "trial": "Free for 14 days"'], ['  "trial": "Free for 7 days"'])
      const legal = edit('src/content/legal/terms.md', ['Fees are $9 a month.'], ['Fees are $12 a month.'])
      const [first, second] = factChanges([copy, legal])
      expect(first).toMatchObject({ why: 'legal', before: 'Fees are $9 a month.', after: 'Fees are $12 a month.' })
      expect(second).toMatchObject({ why: 'copy' })
      const paired = factChanges([edit('src/locales/en/app.json', ['  "title": "Pricing"', '  "trial": "Free for 14 days"'], ['  "intro": "Plans for teams"', '  "trial": "Free for 7 days"'])])[0]
      expect(paired).toMatchObject({ before: '"trial": "Free for 14 days"', after: '"trial": "Free for 7 days"' })
    })
  })
})

describe('the shared comprehension rules (one module for this check and the console guard)', () => {
  it('splits running text into sentences and keys them the same way', () => {
    expect(splitSentences('Fix it. Nothing in this list needs you right now! Done')).toEqual(['Fix it.', 'Nothing in this list needs you right now!', 'Done'])
    expect(asSentence('Nothing in this list needs you right now!')).toBe(asSentence('nothing in this list needs you right now'))
  })

  it('names each raw identifier: SQL names, ids, commands, hashes, API paths, keys, error codes', () => {
    expect(rawIdentifiersIn('Drop public.reports.owner_read with npx supabase on /v1/admin/fixes').map((r) => r.id)).toEqual(['sql-name', 'cli', 'api-path', 'snake-key'])
    expect(rawIdentifiersIn('Every app can be fixed now.')).toEqual([])
  })
})

/** Computing time in ms: other programs on a busy machine do not count, but they still make it slower. */
function computing(unit: string, characters: number, filenames: readonly string[], end = ''): number {
  const text = unit.repeat(Math.ceil(characters / unit.length)) + end
  const before = process.cpuUsage()
  // One file at a time, as the check reads them; a legal text has its own way through.
  for (const filename of filenames) factChanges([{ filename, status: 'modified', patch: `@@ -1 +1 @@\n-${text}\n+${text}z`, head: null }])
  const used = process.cpuUsage(before)
  return (used.user + used.system) / 1000
}

/**
 * Compares times of the same moment, never one with a clock limit, so a slow or busy machine cannot turn it red.
 * Four times the length costs four times as much when each character is read once, 16 times when each starts a new search.
 */
function expectOnePass(unit: string, characters: number, filenames: readonly string[], timesPlainWords = 20) {
  const quarters: number[] = []
  const wholes: number[] = []
  const sentences: number[] = []
  for (let round = 0; round < 3; round++) {
    quarters.push(computing(unit, characters / 4, filenames))
    wholes.push(computing(unit, characters, filenames))
    // With a number at the end: an edit without a digit is not read at all, so it says nothing about the cost of reading.
    sentences.push(computing('Plain words here. ', characters, filenames, '1 '))
  }
  const [quarter, whole, sentence] = [Math.min(...quarters), Math.min(...wholes), Math.min(...sentences)]
  const times = `${quarter} ms for a quarter, ${whole} ms for the whole line, ${sentence} ms for plain words of that length`
  // Below 50 ms the steps of the clock count for more than the work.
  expect(whole / Math.max(quarter, 50), times).toBeLessThan(8)
  // A search with a far limit grows in step too, but each step is dear. Today's code: at most about 4 times plain words.
  expect(whole / Math.max(sentence, 50), times).toBeLessThan(timesPlainWords)
}

/**
 * Characters read by the searches that go through a text (`g`), each from where it starts to what it finds, per
 * character of the line. Counted, not timed: the same number on every machine. replace and matchAll come through exec too.
 */
function timesRead(unit: string, characters: number, filenames: readonly string[]): number {
  const exec = RegExp.prototype.exec
  let read = 0
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    const from = this.lastIndex
    const found = exec.call(this, text)
    if (this.global && !this.sticky) read += (found ? found.index + found[0].length : String(text).length) - from
    return found
  }
  try {
    computing(unit, characters, filenames)
  } finally {
    RegExp.prototype.exec = exec
  }
  return read / characters
}

describe('one very long line of percentages or styles', () => {
  const shapes = { list: '10%, ', closed: '{ 10%, 20% ', steps: '10% { a: b } ', brackets: 'a-[1', gradients: 'linear-gradient(', functions: 'calc(', settings: 'left: 1 ', styles: 'style="', attributes: 'x1="', braces: '{ ', links: '[a](', comments: '<!-- 10% ' }
  // A search with a far limit (up to 1,500 characters from each opening) grows in step with the length, so only plain words show it.
  // Measured 2026-12-24 on the CI machine at load 24 to 44, best of three: that search costs at least 12.7 times plain words.
  // Today's code: brackets 1.46 and links 0.93 at worst in the two runs that printed it, under 2 in five more and under 3 in six.
  const timesPlainWords: Record<string, number> = { brackets: 3, links: 3 }
  // About 0.05 to 0.25 s. An edge function has 2 s for the whole check, and it reads up to 2,000,000 characters.
  it.each(Object.entries(shapes))('200,000 characters are read in one pass: %s', (name, unit) => {
    expectOnePass(unit, 200_000, ['src/A.tsx', 'docs/privacy.md', 'public/index.html'], timesPlainWords[name])
  }, 60_000)
  it.each(Object.entries(shapes))('no search starts again from each opening: %s', (_name, unit) => {
    // Three files, two sides, many patterns: 136 to 337 times today. A finder that forgets its last find: 15,212 at least,
    // while the clock saw only 3.12 times plain words for links.
    expect(timesRead(unit, 20_000, ['src/A.tsx', 'docs/privacy.md', 'public/index.html'])).toBeLessThan(1000)
  })
})

describe('one very long line (a data table or a minified file)', () => {
  const shapes = { word: 'x', digits: '1', numbers: '1,', attributes: 'a="b" ', settings: 'a=1,' }
  // About 0.1 s; each shape took 2 to 20 s when every character started a new search.
  it.each(Object.entries(shapes))('is read in one pass: %s', (_name, unit) => {
    expectOnePass(unit, 40_000, ['src/A.tsx', 'src/pricing.ts', 'src/locales/en.json', 'docs/privacy.md'])
  }, 60_000)
})

describe('a comment in markup that is not closed on its line', () => {
  const change = (filename: string, before: string, after: string) => factChanges([{ filename, status: 'modified', patch: `@@ -1 +1 @@\n-${before}\n+${after}`, head: null }])
  it.each([['public/index.html', ''], ['src/A.tsx', ''], ['public/index.html', '\r'], ['src/A.tsx', '\r']])('%s, line end %j: the comment is no fact, the price before it is', (filename, end) => {
    expect(change(filename, `<p>$9</p> <!-- was $5${end}`, `<p>$9</p> <!-- was $6${end}`)).toEqual([])
    expect(change(filename, `<p>$9</p> <!-- was $5${end}`, `<p>$12</p> <!-- was $5${end}`)[0]).toMatchObject({ facts: { removed: ['$9'], added: ['$12'] } })
  })
})

describe('class values, links and percentages set as styles, read in one pass', () => {
  const change = (before: string, after: string) => factChanges([{ filename: 'docs/privacy.md', status: 'modified', patch: `@@ -1 +1 @@\n-${before}\n+${after}`, head: null }])
  it('a link counts by its words, also after an opening that never closes', () => {
    expect(change('Read [our terms](/terms) today.', 'Read [our terms](/legal/terms) today.')).toEqual([])
    expect(change('[x Read [our terms](/terms) today.', '[x Read [our terms](/legal/terms) today.')).toEqual([])
    expect(change('Read [our terms](/terms) today.', 'Read [your terms](/terms) today.')).toHaveLength(1)
  })
  it('a class value with another opening in it is styling, the price after it is not', () => {
    const screen = (cols: string, price: string) => factChanges([{ filename: 'src/A.tsx', status: 'modified', patch: `@@ -1 +1 @@\n-<p>grid-cols-[a-[10%] $9</p>\n+<p>grid-cols-[a-[${cols}] ${price}</p>`, head: null }])
    expect(screen('20%', '$9')).toEqual([])
    expect(screen('20%', '$12')[0]).toMatchObject({ facts: { removed: ['$9'], added: ['$12'] } })
  })
  it('a width set as an expression is styling up to the next property, the price after it is not', () => {
    const screen = (width: string, price: string) => factChanges([{ filename: 'src/A.tsx', status: 'modified', patch: `@@ -1 +1 @@\n-{ width: n === 3 ? 33% : 50%, label: "$9 a month" }\n+{ width: ${width}, label: "${price} a month" }`, head: null }])
    expect(screen('n === 4 ? 25% : 50%', '$9')).toEqual([])
    expect(screen('n === 4 ? 25% : 50%', '$12')[0]).toMatchObject({ facts: { removed: ['$9'], added: ['$12'] } })
  })
})
