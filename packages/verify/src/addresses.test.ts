// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from '@playwright/test'
import { isOwnStorage, MAX_STEP_CHARS, reportPageOnDeployment, stepDestination } from './addresses.js'
import { parseStep, runAction, verdict } from './index.js'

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

test('a hostile step, long or at the limit, is parsed in no time and opens nothing', async () => {
  // Each pattern costs about 0.2 s once per process to compile (CI timed 134 ms on its first use).
  // A slow pattern is slow on every run, so warming up first and timing the second pass still
  // catches it.
  for (const step of HOSTILE) {
    await play(step)
    stepDestination(step.slice(5), where)
  }
  for (const step of HOSTILE) {
    // The fastest of five runs: a slow pattern is slow on every run, while a busy CI machine
    // only slows some (CI measured 134-186 ms where a quiet machine takes 4 ms). The old
    // patterns took 0.3-10 s on these inputs, so 250 ms still fails them.
    let fastest = Infinity
    let opened: unknown[] = []
    let to: ReturnType<typeof stepDestination> = { skipped: '' } as ReturnType<typeof stepDestination>
    for (let run = 0; run < 5; run++) {
      const started = performance.now()
      ;({ opened } = await play(step))
      to = stepDestination(step.slice(5), where)
      fastest = Math.min(fastest, performance.now() - started)
    }
    assert.ok(fastest < 250, `${JSON.stringify(step.slice(0, 12))} (${step.length}) took ${Math.round(fastest)} ms at best`)
    assert.deepEqual(opened, [])
    assert.ok('skipped' in to || step.length <= MAX_STEP_CHARS)
  }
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
