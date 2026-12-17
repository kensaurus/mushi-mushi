// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from '@playwright/test'
import { isOwnStorage, reportPageOnDeployment } from './addresses.js'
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

test('the first page is always on the deployment', () => {
  assert.equal(reportPageOnDeployment('https://app.example/shop?u=1#x', where.deploymentUrl), 'https://pr-12.preview.example/shop')
  assert.equal(new URL(reportPageOnDeployment('https://app.example//other.example/x', where.deploymentUrl)).origin, 'https://pr-12.preview.example')
})

test("a screenshot is read only from the project's own storage", () => {
  const supabase = 'https://ref.supabase.co'
  assert.equal(isOwnStorage('https://ref.supabase.co/storage/v1/object/sign/a.png', supabase), true)
  for (const url of ['https://other.example/a.png', 'http://ref.supabase.co/a.png', 'https://ref.supabase.co.other.example/a.png', 'file:///tmp/a.png', 'not a url']) assert.equal(isOwnStorage(url, supabase), false, url)
})
