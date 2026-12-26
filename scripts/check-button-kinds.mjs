#!/usr/bin/env node
/**
 * Every console `Btn` says what KIND of action it is (ADR 0130; owner, 2026-12-07: "every button is
 * in same color and same style"): `kind="save|fix|triage|run|send|bring|open|destructive|quiet"`,
 * or an `intent` that already names one. A button that only navigates (`to`, `href`) is `open`:
 * merging, messaging people or spending must never look like opening a page, or the reverse.
 *
 * A Btn whose own handler calls `window.open` or sets `window.location.href` leaves Mushi, so it says
 * `external` (the external-link icon); an `href` Btn gets the icon by itself.
 *
 * A ConfirmDialog with `tone="danger"` names its `confirmKind`: danger is not always a delete.
 *
 * HELD: Screens, being rewritten (R4). Anything goes there until that lands.
 * KNOWN: buttons that are really rows, chips or inline links. A file's count may only go down.
 *
 * One filled button per area (ADR 0130 §7; console review 2026-12-18, P6.2), as a ratchet:
 *   - secondFilled: a second filled `Btn` inside one top-level `Section`, `Card`, `Panel` or
 *     `<section>` (the first one is that area's main action);
 *   - filledInRow: a filled `Btn` inside an array `.map(` render, one per row;
 *   - noVariant: a `Btn` with no `variant` and no `intent`. It is filled (the default is primary),
 *     so new buttons say how strong they are.
 * "Filled" is lib/buttonKind.ts strengthOf() === 'main'. A `variant={…}` or `intent={…}` expression
 * counts as filled when any of its quoted values is. button-areas-baseline.json holds each file's
 * counts; a count may only go down. `--write` regenerates it: from scratch when the file is missing,
 * otherwise only lowering counts (a raise is a hand edit, reviewed).
 *
 * Run: pnpm check:button-kinds. check-button-kinds.test.mjs keeps it honest.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elements, lineAt, listTsx, read } from './ia-guards-lib.mjs'

/** Path prefixes under apps/admin/src/ whose buttons get their kinds with the Screens rewrite (R4). */
export const HELD = []

export const KNOWN = new Map([
  ['components/Layout.tsx', 5],
  ['components/AskMushiSidebar.tsx', 4],
  ['components/ci/CiPlacementSection.tsx', 1],
  ['components/explore/ExploreMapControls.tsx', 2],
  ['components/integrations/PlatformIntegrationCard.tsx', 2],
  ['components/mcp/McpSetupPanel.tsx', 1],
  ['components/onboarding/FirstDiagnosisScreen.tsx', 1],
  ['components/prompt-lab/PromptLabSnapshotStrip.tsx', 1],
  ['components/reports/DispatchPreflightBanner.tsx', 1],
  ['components/skills/PipelineRunDetail.tsx', 1],
  ['components/skills/PipelineRunsTab.tsx', 1],
  ['components/skills/SkillCatalogTab.tsx', 1],
  ['components/tester/TesterLayout.tsx', 1],
  ['components/timeline/TimelineControls.tsx', 1],
  ['components/ui/page-first-step.tsx', 1],
  ['components/voice/VoiceRecorderCard.tsx', 1],
  ['pages/JudgePage.tsx', 5],
  ['pages/LoginPage.tsx', 3],
  ['pages/OnboardingPage.tsx', 3],
  ['pages/OrganizationSettingsPage.tsx', 1],
  ['pages/PublicIntegrationsPage.tsx', 2],
  ['pages/QueryPage.tsx', 4],
  ['pages/RepoPage.tsx', 1],
  ['pages/ReporterEmailLinkPage.tsx', 1],
  ['pages/SetupCopilotPage.tsx', 1],
  ['pages/StoragePage.tsx', 1],
])

const KINDS = ['save', 'fix', 'triage', 'run', 'send', 'bring', 'open', 'destructive', 'quiet']
const SRC = 'apps/admin/src/'

/** Attributes written on the tag itself: text inside `{…}` values is blanked. */
function ownAttrs(attrs) {
  let depth = 0
  return [...attrs].map((c) => {
    if (c === '}') depth -= 1
    const out = depth > 0 ? ' ' : c
    if (c === '{') depth += 1
    return out
  }).join('')
}

/** Comments blanked, offsets kept: `<Btn>` in prose is not a button. */
const blank = (m) => m.replace(/[^\n]/g, ' ')
// Line comments first, and "/*" opens a comment only where one can start: "/org/:slug/settings/*" in a
// comment or a route hid every button down to the next "*/".
const stripComments = (src) => src.replace(/^\s*\/\/.*$/gm, blank).replace(/(?<![\w/:*'"`-])\/\*[^]*?\*\//g, blank)

/** Buttons with no kind, and links with a kind that does something, in one file. */
export function scanFile(source) {
  const src = stripComments(source)
  const plain = []
  const wrong = []
  for (const e of elements(src, 'Btn')) {
    const own = ownAttrs(e.attrs)
    const line = lineAt(src, e.start)
    const kind = own.match(/(?:^|\s)kind="([^"]*)"/)?.[1]
    if (!/(?:^|\s)(kind|intent)=/.test(own)) plain.push(line)
    if (kind !== undefined && !KINDS.includes(kind)) wrong.push(`${line} unknown kind "${kind}"`)
    // `_self` is a deeplink into the person's editor, not another site.
    if (/window\.open\((?![^)]*_self)|window\.location\.href\s*=/.test(e.attrs) && !/(?:^|\s)external(?:=|\s|$)/.test(own)) wrong.push(`${line} opens another site in its handler: add \`external\``)
    if (kind && kind !== 'open' && kind !== 'quiet' && /(?:^|\s)(to|href)=/.test(own)) wrong.push(`${line} kind="${kind}" on a link: it only opens something, so kind="open"`)
  }
  const danger = elements(src, 'ConfirmDialog').filter((e) => /(?:^|\s)tone=(?:"danger"|\{[^]*?'danger')/.test(e.attrs) && !/(?:^|\s)confirmKind=/.test(ownAttrs(e.attrs))).map((e) => lineAt(src, e.start))
  return { plain, wrong, danger }
}

/** Variants a filled button uses (lib/buttonKind.ts strengthOf: 'main'). */
const FILLED_VARIANTS = ['primary', 'accent', 'fix', 'triage', 'destructive']
/** lib/actionIntent.ts ACTION_INTENT_VARIANT. */
const INTENT_VARIANT = { fix: 'fix', triage: 'triage', primary: 'primary', neutral: 'ghost', destructive: 'destructive' }
/** The areas ADR 0130 §7 counts one main button in. */
const AREA_TAGS = ['Section', 'Card', 'Panel', 'section']

/** strengthOf(variant, kind) === 'main', as lib/buttonKind.ts says it. */
const isMain = (variant, kind) => variant === 'destructive' || (FILLED_VARIANTS.includes(variant) && kind !== 'destructive')

/** The value of `name=` on a tag: a literal string, the text of an expression, or undefined. */
function attrValue(attrs, own, name) {
  const lit = own.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))
  if (lit) return { literal: lit[1] }
  const at = own.search(new RegExp(`(?:^|\\s)${name}=\\{`))
  if (at < 0) return undefined
  const open = attrs.indexOf('{', at)
  let depth = 0
  for (let i = open; i < attrs.length; i += 1) {
    if (attrs[i] === '{') depth += 1
    else if (attrs[i] === '}' && --depth === 0) return { expr: attrs.slice(open + 1, i) }
  }
  return { expr: attrs.slice(open + 1) }
}

/** Whether a Btn is filled, and whether it says its variant (or intent) at all. */
export function btnStrength(attrs) {
  const own = ownAttrs(attrs)
  const kind = own.match(/(?:^|\s)kind="([^"]*)"/)?.[1]
  const variant = attrValue(attrs, own, 'variant')
  const intent = attrValue(attrs, own, 'intent')
  const quoted = (v) => [...(v.expr ?? '').matchAll(/['"`]([a-zA-Z]+)['"`]/g)].map((m) => m[1])
  // An intent wins over a variant (Btn: `intent ? ACTION_INTENT_VARIANT[intent] : variant`).
  const from = intent ?? variant
  const variants = !from ? ['primary'] : intent ? (from.literal !== undefined ? [from.literal] : quoted(from)).map((i) => INTENT_VARIANT[i] ?? i) : from.literal !== undefined ? [from.literal] : quoted(from)
  return { filled: variants.some((v) => isMain(v, kind)), explicit: !!(variant || intent) }
}

/** Where an array `.map(` call's arguments start and end. Strings and templates in code are skipped. */
export function mapRanges(src) {
  const out = []
  for (const m of src.matchAll(/\.map\(/g)) {
    const open = m.index + m[0].length - 1
    let depth = 0
    let i = open
    for (; i < src.length; i += 1) {
      const c = src[i]
      if ((c === "'" || c === '"' || c === '`') && codeQuote(src, i)) { i = stringEnd(src, i); continue }
      if (c === '(') depth += 1
      else if (c === ')' && --depth === 0) break
    }
    out.push({ start: open, end: i })
  }
  return out
}

/** A quote opens a string only in code (after `=`, `(`, `,` …), not inside JSX text ("Don't"). */
function codeQuote(src, i) {
  let j = i - 1
  while (j >= 0 && (src[j] === ' ' || src[j] === '\n' || src[j] === '\t' || src[j] === '\r')) j -= 1
  return j < 0 || '=(,:?[{}+!&|;>'.includes(src[j]) || /\breturn$/.test(src.slice(Math.max(0, j - 5), j + 1))
}

function stringEnd(src, i) {
  const q = src[i]
  for (let j = i + 1; j < src.length; j += 1) {
    if (src[j] === '\\') { j += 1; continue }
    if (q !== '`' && src[j] === '\n') return i
    if (src[j] === q) return j
  }
  return i
}

/** The ratchet's three counts for one file, with the lines behind them. */
export function scanAreas(source) {
  const src = stripComments(source)
  const btns = elements(src, 'Btn').map((e) => ({ at: e.start, line: lineAt(src, e.start), ...btnStrength(e.attrs) }))
  const areas = AREA_TAGS.flatMap((t) => elements(src, t)).sort((a, b) => a.start - b.start || b.end - a.end)
  const top = []
  for (const a of areas) if (!top.some((t) => a.start >= t.start && a.start < t.end)) top.push(a)
  const secondFilled = top.flatMap((a) => btns.filter((b) => b.filled && b.at > a.start && b.at < a.end).slice(1).map((b) => b.line))
  const rows = mapRanges(src)
  const filledInRow = btns.filter((b) => b.filled && rows.some((r) => b.at > r.start && b.at < r.end)).map((b) => b.line)
  const noVariant = btns.filter((b) => !b.explicit).map((b) => b.line)
  return { secondFilled, filledInRow, noVariant }
}

const AREA_KEYS = ['secondFilled', 'filledInRow', 'noVariant']
const AREA_WORDS = {
  secondFilled: 'a second filled Btn in one area (one main action per area, ADR 0130 §7)',
  filledInRow: 'a filled Btn in a mapped row (every row would shout)',
  noVariant: 'a Btn with no variant (it is filled by default: say how strong it is)',
}

/** Every file's counts, only the files with any. */
export function scanAllAreas(root) {
  const out = {}
  for (const f of listTsx(root)) {
    const r = scanAreas(read(root, f))
    const counts = Object.fromEntries(AREA_KEYS.filter((k) => r[k].length).map((k) => [k, r[k].length]))
    if (Object.keys(counts).length) out[f.slice(SRC.length)] = { counts, lines: r }
  }
  return out
}

/** Over the baseline (a failure) and under it (a note to lower it). */
export function compareAreas(found, baseline) {
  const over = []
  const lower = []
  for (const [file, { counts, lines }] of Object.entries(found)) {
    for (const k of AREA_KEYS) {
      const now = counts[k] ?? 0
      const was = baseline[file]?.[k] ?? 0
      if (now > was) over.push(`${SRC}${file}: ${now} × ${AREA_WORDS[k]}, allowed ${was} (lines ${lines[k].join(', ')})`)
      else if (now < was) lower.push(`${SRC}${file}: ${k} ${now}, baseline says ${was}`)
    }
  }
  for (const [file, was] of Object.entries(baseline)) {
    if (found[file]) continue
    for (const k of AREA_KEYS) if ((was[k] ?? 0) > 0) lower.push(`${SRC}${file}: ${k} 0, baseline says ${was[k]}`)
  }
  return { over, lower }
}

/** `--write`: from the scan when there is no baseline, else every count may only go down. */
export function nextAreaBaseline(found, baseline) {
  const next = {}
  const files = baseline ? Object.keys(baseline) : Object.keys(found)
  for (const file of files.sort()) {
    const counts = {}
    for (const k of AREA_KEYS) {
      const now = found[file]?.counts[k] ?? 0
      const v = baseline ? Math.min(baseline[file]?.[k] ?? 0, now) : now
      if (v > 0) counts[k] = v
    }
    if (Object.keys(counts).length) next[file] = counts
  }
  return next
}

export const AREA_BASELINE = 'scripts/button-areas-baseline.json'

export function checkButtonKinds(root, known = KNOWN, held = HELD) {
  const files = listTsx(root)
  const violations = []
  const lower = []
  let left = 0
  let waiting = 0
  for (const f of files) {
    const { plain, wrong, danger } = scanFile(read(root, f))
    violations.push(...wrong.map((w) => `${f}:${w}`))
    if (held.some((h) => f.startsWith(SRC + h))) { waiting += plain.length; continue }
    left += plain.length
    violations.push(...danger.map((l) => `${f}:${l} ConfirmDialog tone="danger" with no confirmKind`))
    const allowed = known.get(f.slice(SRC.length)) ?? 0
    if (plain.length > allowed) violations.push(...plain.map((l) => `${f}:${l} Btn with no kind (${plain.length}, allowed ${allowed})`))
    else if (plain.length < allowed) lower.push(`${f}: ${plain.length} left, KNOWN says ${allowed}`)
  }
  return { files: files.length, violations, lower, left, waiting }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const baselinePath = join(root, AREA_BASELINE)
  // One read, no exists-then-read race: a missing baseline is null (the first --write builds it).
  let baseline = null
  try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err
  }
  const found = scanAllAreas(root)
  if (process.argv.includes('--write')) {
    writeFileSync(baselinePath, `${JSON.stringify(nextAreaBaseline(found, baseline), null, 2)}\n`)
    console.log(`check-button-kinds: ${AREA_BASELINE} ${baseline ? 'lowered where counts went down' : 'written from the scan'}.`)
    process.exit(0)
  }
  const r = checkButtonKinds(root)
  for (const v of r.violations) console.error(`✗ ${v}`)
  if (r.violations.length) {
    console.error('\nGive the Btn a `kind` (apps/admin/src/lib/buttonKind.ts, ADR 0130): what it does, not how loud it is.')
    process.exit(1)
  }
  const areas = compareAreas(found, baseline ?? {})
  for (const v of areas.over) console.error(`✗ ${v}`)
  if (areas.over.length) {
    console.error('\nOne filled button per area (ADR 0130 §7): make the others `variant="ghost"` or `"link"`, and give every new Btn a `variant`.')
    process.exit(1)
  }
  for (const l of areas.lower) console.log(`note: ${l}. Run node scripts/check-button-kinds.mjs --write to lock it in.`)
  // A note, not a failure: a branch that removes a button must not go red for it.
  for (const l of r.lower) console.log(`note: ${l}. Lower its line.`)
  const left = Object.fromEntries(AREA_KEYS.map((k) => [k, Object.values(found).reduce((n, f) => n + (f.counts[k] ?? 0), 0)]))
  console.log(`✅ check-button-kinds: ${r.files} files; ${r.left} rows and inline links on the burndown, ${r.waiting} held for a page rewrite.`)
  console.log(`   one filled button per area: ${left.secondFilled} second filled, ${left.filledInRow} filled in a row, ${left.noVariant} with no variant, none new (${AREA_BASELINE}).`)
}
