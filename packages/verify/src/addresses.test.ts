// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from '@playwright/test'
import { isOwnStorage, MAX_STEP_CHARS, reportPageOnDeployment, stepDestination } from './addresses.js'
import { fillWithParts, parseStep, runAction, typeStepParts, verdict } from './index.js'

const where = { deploymentUrl: 'https://pr-12.preview.example/', pageUrl: 'https://app.example/shop?u=1' }

/** What one step does: the pages a browser would be sent to, and the step's result. */
async function play(step: string) {
  const opened: string[] = []
  const page = { goto: async (url: string) => void opened.push(url) } as unknown as Page
  return { opened, result: await runAction(page, step, parseStep(step), where) }
}

for (const [step, url] of [
  ['go to /cart', 'https://pr-12.preview.example/cart'],
  ['Open the /cart page.', 'https://pr-12.preview.example/cart'],
  ['navigate /checkout?step=2#pay', 'https://pr-12.preview.example/checkout?step=2#pay'],
  ['navigate to "https://pr-12.preview.example/cart"', 'https://pr-12.preview.example/cart'],
  // The app the report came from: the same page, on the deployment under test.
  ['go to https://app.example/cart', 'https://pr-12.preview.example/cart'],
  ['go to https://app.example//other.example/x', 'https://pr-12.preview.example//other.example/x'],
] as const) {
  test(`"${step}" opens that page on the deployment`, async () => {
    const { opened, result } = await play(step)
    assert.deepEqual(opened, [url])
    assert.equal(result.success, true)
  })
}

for (const step of [
  'go to https://other.example/cart',
  'go to //other.example/cart',
  'go to /\\other.example/cart',
  'open http://pr-12.preview.example/cart',
  'open http://127.0.0.1:8080/',
  'open http://169.254.10.10/',
  'open file:///tmp/marker.txt',
  'open data:text/html,hello',
  'open javascript:void(0)',
  'go to https://me@pr-12.preview.example/cart',
  'go to the cart page',
]) {
  test(`"${step}" is skipped with a reason`, async () => {
    const { opened, result } = await play(step)
    assert.deepEqual(opened, [])
    assert.equal(result.skipped, true)
    assert.equal(typeof result.reason, 'string')
    assert.notEqual(result.success, false)
  })
}

test('a run whose every step was skipped did not pass', () => {
  const skipped = { skipped: true, reason: 'x' }
  assert.equal(verdict([skipped, skipped], 0), 'error')
  assert.equal(verdict([skipped, { success: true }], 0), 'passed')
  assert.equal(verdict([skipped, { success: false }], 0), 'failed')
  assert.equal(verdict([{ success: true }], 0.2), 'failed')
  // No steps at all: the page opened and its picture was compared, as before.
  assert.equal(verdict([], 0), 'passed')
})

// CodeQL 516/517: report text is hostile, so no step may make parsing slow. The first three took
// 0.3-10 s with the old patterns; the rest (audits2, 2026-12-17) took 0.8 s each at 2000 characters.
const AT_LIMIT = (head: string, fill: string, tail = '') => head + fill.repeat(Math.ceil(MAX_STEP_CHARS / fill.length)).slice(0, MAX_STEP_CHARS - head.length - tail.length) + tail
const HOSTILE = [
  `open x${'".'.repeat(30_000)}y`,
  `open\t${'\t\t'.repeat(30_000)}!\n!`,
  `open ${' '.repeat(60_000)}x\ny`,
  AT_LIMIT('open x', '".', 'y'),
  AT_LIMIT('open\t', '\t\t', '!\n!'),
  AT_LIMIT('check ', ' ', '!'),
  AT_LIMIT('verify that', ' \t', '!'),
  AT_LIMIT('type ', ' ', 'x'),
  AT_LIMIT('fill ', ' ', 'x'),
  AT_LIMIT('enter ', ' ', ' into'),
  AT_LIMIT('select "', ' ', '" from'),
  // audits2's own, at 2000 characters: no longer parsed at all.
  `check ${' '.repeat(1990)}x`,
  `verify that${' \t'.repeat(994)}x`,
  `type ${' '.repeat(1990)}x`,
  `fill ${' '.repeat(1990)}x`,
]

/** A step of the same length and verb with nothing to backtrack on: the machine's own speed for this work. */
const BENIGN = (step: string) => {
  const verb = step.match(/^[a-z]+(?: that)?/i)?.[0] ?? 'observe'
  return `${verb} ${'a'.repeat(Math.max(0, step.length - verb.length - 1))}`
}

/** The fastest of five runs of one step: a slow pattern is slow on every run, a busy machine only on some. */
async function fastestOf(step: string): Promise<{ ms: number; opened: unknown[]; to: ReturnType<typeof stepDestination> }> {
  let ms = Infinity
  let opened: unknown[] = []
  let to = { skipped: '' } as ReturnType<typeof stepDestination>
  for (let run = 0; run < 5; run++) {
    const started = performance.now()
    ;({ opened } = await play(step))
    to = stepDestination(step.slice(5), where)
    ms = Math.min(ms, performance.now() - started)
  }
  return { ms, opened, to }
}

test('a hostile step, long or at the limit, is parsed in no time and opens nothing', async () => {
  // Each pattern costs about 0.2 s once per process to compile (CI timed 134 ms on its first use).
  // A slow pattern is slow on every run, so warming up first and timing the second pass still
  // catches it.
  for (const step of HOSTILE) {
    await play(step)
    stepDestination(step.slice(5), where)
    await play(BENIGN(step))
  }
  for (const step of HOSTILE) {
    // Relative, not absolute: a loaded runner slows the benign step of the same length as much as
    // the hostile one (the 2026-12-17 release run took 298 ms where a quiet machine takes 4 ms).
    // The old patterns took 0.3-10 s on these inputs, hundreds of times their benign twin, so
    // max(50 ms, 20 x the benign time) still fails them.
    const baseline = (await fastestOf(BENIGN(step))).ms
    const { ms, opened, to } = await fastestOf(step)
    const limit = Math.max(50, 20 * baseline)
    assert.ok(ms < limit, `${JSON.stringify(step.slice(0, 12))} (${step.length}) took ${Math.round(ms)} ms at best; a benign step of that length takes ${Math.round(baseline)} ms (limit ${Math.round(limit)} ms)`)
    assert.deepEqual(opened, [])
    assert.ok('skipped' in to || step.length <= MAX_STEP_CHARS)
  }
})

// parseStep stops at MAX_STEP_CHARS, so these helpers are timed directly at 2,000 characters, where
// the patterns they replaced took 700-840 ms (cubic in the length) against a benign twin's 0 ms.
test('the type and fill helpers stay linear on 2,000 characters of whitespace', () => {
  const N = 2000
  const pad = (head: string, unit: string, tail = '') => head + unit.repeat(Math.ceil(N / unit.length)).slice(0, N - head.length - tail.length) + tail
  const fastest = (f: () => unknown) => {
    let best = Infinity
    for (let run = 0; run < 5; run++) {
      const started = performance.now()
      f()
      best = Math.min(best, performance.now() - started)
    }
    return best
  }
  const cases: Array<[string, (s: string) => unknown, string]> = [
    ['type spaces', typeStepParts, pad('type ', ' ', 'x')],
    ['type spaces in', typeStepParts, pad('type ', ' ', 'in')],
    ['type into spaces', typeStepParts, pad('type into ', ' ', 'x')],
    ['type in-runs', typeStepParts, pad('type a', ' in', 'x')],
    ['type quotes', typeStepParts, pad('type ', '" ', 'x')],
    ['fill spaces', fillWithParts, pad('fill ', ' ', 'x')],
    ['fill with-runs', fillWithParts, pad('fill a', ' with', ' "x"')],
    ['fill spaces with', fillWithParts, pad('fill a', ' ', ' with "x"')],
  ]
  for (const [name, helper, hostile] of cases) {
    const benign = `${hostile.split(' ')[0]} ${'a'.repeat(hostile.length - hostile.split(' ')[0]!.length - 1)}`
    fastest(() => helper(hostile))
    const baseline = fastest(() => helper(benign))
    const ms = fastest(() => helper(hostile))
    assert.ok(ms < Math.max(50, 20 * baseline), `${name}: ${Math.round(ms)} ms at ${hostile.length} characters (benign ${Math.round(baseline)} ms)`)
  }
})

test('type and fill steps parse as before', () => {
  assert.deepEqual(parseStep('type "hello" into #email'), { action: 'type', value: 'hello', target: '#email' })
  assert.deepEqual(parseStep("type 'a b' in the box"), { action: 'type', value: 'a b', target: 'the box' })
  assert.deepEqual(parseStep('type hello into search'), { action: 'type', value: 'hello', target: 'search' })
  assert.deepEqual(parseStep('fill in name into field'), { action: 'type', value: 'name', target: 'field' })
  assert.deepEqual(parseStep('type a in b in c'), { action: 'type', value: 'a', target: 'b in c' })
  assert.deepEqual(parseStep('type  x  into  y  '), { action: 'type', value: 'x', target: 'y' })
  assert.deepEqual(parseStep('fill email with "x@y.z"'), { action: 'type', target: 'email', value: 'x@y.z' })
  assert.deepEqual(parseStep('Fill Name With "Bo"'), { action: 'type', target: 'Name', value: 'Bo' })
  assert.deepEqual(parseStep('fill a with b with "c"'), { action: 'type', target: 'a with b', value: 'c' })
  // A whitespace-only value or an empty target was never a real step: not typed now.
  assert.equal(typeStepParts('type   in a'), null)
  assert.equal(typeStepParts('enter abc in  '), null)
  assert.equal(fillWithParts('type    with "a"'), null)
})

test('navigate, go to and open take the rest of the step as the address', () => {
  assert.deepEqual(parseStep('navigate to   /cart '), { action: 'navigate', target: '/cart' })
  assert.deepEqual(parseStep('Navigate /cart'), { action: 'navigate', target: '/cart' })
  assert.deepEqual(parseStep('go to /cart'), { action: 'navigate', target: '/cart' })
  assert.deepEqual(parseStep('open\t/cart'), { action: 'navigate', target: '/cart' })
  assert.deepEqual(parseStep('opener'), { action: 'observe' })
  assert.deepEqual(parseStep('open'), { action: 'observe' })
})

test('the first page is always on the deployment', () => {
  assert.equal(reportPageOnDeployment('https://app.example/shop?u=1#x', where.deploymentUrl), 'https://pr-12.preview.example/shop')
  assert.equal(new URL(reportPageOnDeployment('https://app.example//other.example/x', where.deploymentUrl)).origin, 'https://pr-12.preview.example')
})

test("a screenshot is read only from the project's own storage", () => {
  const supabase = 'https://ref.supabase.co'
  assert.equal(isOwnStorage('https://ref.supabase.co/storage/v1/object/sign/a.png', supabase), true)
  for (const url of ['https://other.example/a.png', 'http://ref.supabase.co/a.png', 'https://ref.supabase.co.other.example/a.png', 'file:///tmp/a.png', 'not a url']) assert.equal(isOwnStorage(url, supabase), false, url)
})
