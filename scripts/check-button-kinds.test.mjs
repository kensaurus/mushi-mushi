/**
 * check-button-kinds (ADR 0130) reads the real console, finds a planted Btn with no kind and a link
 * dressed as an action, ignores comments and nested elements, and leaves the r14 screens alone.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AREA_BASELINE, btnStrength, checkButtonKinds, compareAreas, HELD, KNOWN, mapRanges, nextAreaBaseline, scanAllAreas, scanAreas, scanFile } from './check-button-kinds.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('the real console passes', () => {
  const r = checkButtonKinds(ROOT)
  assert.ok(r.files > 500, `read ${r.files} files`)
  assert.deepEqual(r.violations, [])
})

test('a Btn needs a kind or an intent of its own', () => {
  const src = `
// <Btn> in a comment
<Btn variant="ghost" onClick={() => go()}>Refresh</Btn>
<Btn kind="bring" glyph="refresh">Refresh</Btn>
<Btn intent="fix">Fix</Btn>
<Btn leadingIcon={<Icon kind="x" />}>Plain</Btn>`
  assert.deepEqual(scanFile(src), { plain: [3, 6], wrong: [], danger: [] })
})

test('a path that ends in /* is not a comment: the buttons after it are read', () => {
  assert.deepEqual(scanFile('// `/org/:slug/settings/*` names a team\n<Btn>a</Btn>\n{/* note */}').plain, [2])
  assert.deepEqual(scanFile('<Route path="/org/*" />\n<Btn>a</Btn>\n{/* <Btn>b</Btn> */}').plain, [2])
})

test('a link only opens something, and a kind must exist', () => {
  assert.equal(scanFile('<Btn kind="send" to="/fixes">Merge</Btn>').wrong.length, 1)
  assert.equal(scanFile('<Btn kind="merge">Merge</Btn>').wrong.length, 1)
  assert.deepEqual(scanFile('<Btn kind="open" to="/fixes">Open fixes</Btn>').wrong, [])
})

test('a handler that opens another site says external', () => {
  assert.equal(scanFile('<Btn kind="open" onClick={() => window.open(url)}>Open guide</Btn>').wrong.length, 1)
  assert.deepEqual(scanFile('<Btn kind="open" external onClick={() => window.open(url)}>Open guide</Btn>').wrong, [])
  assert.deepEqual(scanFile('<Btn kind="open" href="https://stripe.com">Portal</Btn>').wrong, [])
  assert.deepEqual(scanFile("<Btn kind=\"open\" onClick={() => window.open(url, '_self')}>Open again</Btn>").wrong, [])
})

test('a danger dialog names its confirmKind', () => {
  assert.deepEqual(scanFile('<ConfirmDialog tone="danger" confirmLabel="Retry 7" />').danger, [1])
  assert.deepEqual(scanFile("<ConfirmDialog tone={bad ? 'danger' : 'default'} />").danger, [1])
  assert.deepEqual(scanFile('<ConfirmDialog tone="danger" confirmKind="fix" />').danger, [])
  assert.deepEqual(scanFile('<ConfirmDialog title="Save?" />').danger, [])
})

test('a file over its count fails, one under it is only a note, and held screens never fail', () => {
  const [file, count] = [...KNOWN][0]
  assert.ok(checkButtonKinds(ROOT, new Map([...KNOWN, [file, count - 1]])).violations.some((v) => v.includes(file)))
  const loose = checkButtonKinds(ROOT, new Map([...KNOWN, [file, count + 1]]))
  assert.deepEqual(loose.violations, [])
  assert.ok(loose.lower.some((l) => l.includes(file)))
  // Nothing is held since Screens got its kinds (r16). A held path still turns its failures into "waiting".
  assert.equal(checkButtonKinds(ROOT).waiting, 0)
  const unlisted = new Map([...KNOWN].filter(([f]) => f !== file))
  assert.ok(checkButtonKinds(ROOT, unlisted, HELD).violations.some((v) => v.includes(file)))
  const held = checkButtonKinds(ROOT, unlisted, [file])
  assert.ok(held.waiting > 0)
  assert.ok(!held.violations.some((v) => v.includes(file)))
})

// One filled button per area (ADR 0130 §7; console review 2026-12-18, P6.2).
test('filled is what strengthOf calls main: no variant is primary, ghost and link are not, an expression counts if any branch is', () => {
  assert.deepEqual(btnStrength(' kind="save"'), { filled: true, explicit: false })
  assert.deepEqual(btnStrength(' kind="save" variant="primary"'), { filled: true, explicit: true })
  assert.deepEqual(btnStrength(' kind="open" variant="ghost"'), { filled: false, explicit: true })
  assert.deepEqual(btnStrength(' kind="open" variant="link"'), { filled: false, explicit: true })
  assert.equal(btnStrength(' kind="destructive" variant="primary"').filled, false)
  assert.equal(btnStrength(' kind="destructive" variant="destructive"').filled, true)
  assert.equal(btnStrength(` kind="send" variant={on ? 'primary' : 'ghost'}`).filled, true)
  assert.equal(btnStrength(` kind="send" variant={on ? 'link' : 'ghost'}`).filled, false)
  assert.deepEqual(btnStrength(' intent="fix"'), { filled: true, explicit: true })
  assert.equal(btnStrength(' intent="neutral"').filled, false)
  // An intent wins over a variant, as in Btn.
  assert.equal(btnStrength(' intent="neutral" variant="primary"').filled, false)
})

test('a second filled Btn in one top-level area, a filled Btn in a mapped row, and a Btn with no variant', () => {
  const src = `
<Card>
  <Btn kind="save" variant="primary">Save</Btn>
  <Section>
    <Btn kind="run">Run</Btn>
  </Section>
  <Btn kind="open" variant="ghost">Open</Btn>
</Card>
<section>
  <Btn kind="save" variant="primary">Save</Btn>
</section>
{rows.map((r) => (
  <li key={r.id}>Don't wait: <Btn kind="fix" variant="primary">Fix</Btn> <Btn kind="open" variant="link">Open</Btn></li>
))}
<Btn kind="bring" variant="ghost">Refresh</Btn>`
  assert.deepEqual(scanAreas(src), { secondFilled: [5], filledInRow: [13], noVariant: [5] })
  // A comment and a mapped row with only quiet buttons count nothing.
  assert.deepEqual(scanAreas(`// <Card><Btn>a</Btn><Btn>b</Btn></Card>\n{xs.map((x) => <Btn kind="open" variant="ghost">{x}</Btn>)}`), { secondFilled: [], filledInRow: [], noVariant: [] })
})

test('a .map( range ends at its own parenthesis, past strings and JSX text with apostrophes', () => {
  const src = "a.map((x) => f(')', \"(\", `)${x}`)) + b.map(() => <p>Don't (really)</p>) + c"
  const [one, two] = mapRanges(src)
  assert.equal(src.slice(one.start, one.end + 1), "((x) => f(')', \"(\", `)${x}`))")
  assert.equal(src.slice(two.start, two.end + 1), "(() => <p>Don't (really)</p>)")
})

test('the real console matches its committed baseline, and a count may only go down', () => {
  const baseline = JSON.parse(readFileSync(resolve(ROOT, AREA_BASELINE), 'utf8'))
  const found = scanAllAreas(ROOT)
  assert.deepEqual(compareAreas(found, baseline).over, [])
  const [file, counts] = Object.entries(baseline).find(([, c]) => (c.noVariant ?? 0) > 0)
  // One fewer allowed: the file fails. One more allowed: only a note.
  assert.ok(compareAreas(found, { ...baseline, [file]: { ...counts, noVariant: counts.noVariant - 1 } }).over.some((v) => v.includes(file)))
  assert.ok(compareAreas(found, { ...baseline, [file]: { ...counts, noVariant: counts.noVariant + 1 } }).lower.some((l) => l.includes(file)))
  // A new file with a filled row is over a baseline that does not list it.
  const planted = { ...found, 'pages/NewPage.tsx': { counts: { filledInRow: 1 }, lines: { secondFilled: [], filledInRow: [3], noVariant: [] } } }
  assert.equal(compareAreas(planted, baseline).over.length, 1)
})

test('--write builds the baseline from the scan once, then only lowers it', () => {
  const found = { 'a.tsx': { counts: { noVariant: 2, secondFilled: 1 } }, 'b.tsx': { counts: { filledInRow: 1 } } }
  assert.deepEqual(nextAreaBaseline(found, null), { 'a.tsx': { secondFilled: 1, noVariant: 2 }, 'b.tsx': { filledInRow: 1 } })
  const grown = { 'a.tsx': { counts: { noVariant: 3 } }, 'b.tsx': { counts: { filledInRow: 1 } }, 'c.tsx': { counts: { noVariant: 1 } } }
  assert.deepEqual(nextAreaBaseline(grown, { 'a.tsx': { noVariant: 2, secondFilled: 1 }, 'b.tsx': { filledInRow: 1 } }), { 'a.tsx': { noVariant: 2 }, 'b.tsx': { filledInRow: 1 } })
})
