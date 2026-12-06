/**
 * The GitHub webhook logs one line per verified delivery (release 8): event
 * type, action and delivery id, nothing else from the payload, so "does GitHub
 * send pull_request_review?" is answered from function_logs.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deliveryLogFields } from '../../supabase/functions/_shared/github-delivery-log.ts'

const ID = '72d3162e-cc78-11e3-81ab-4c9367dc0958'

describe('deliveryLogFields', () => {
  it('a review delivery logs its event, action and delivery id', () => {
    const raw = JSON.stringify({ action: 'submitted', review: { body: 'looks good', user: { login: 'someone' } }, repository: { full_name: 'acme/app' } })
    expect(deliveryLogFields('pull_request_review', ID, raw)).toEqual({ event: 'pull_request_review', action: 'submitted', deliveryId: ID })
  })

  it('logs nothing else from the payload: no login, repository or body', () => {
    const raw = JSON.stringify({ action: 'created', comment: { body: 'secret-ish text' }, sender: { login: 'someone' }, repository: { full_name: 'acme/app' } })
    const line = JSON.stringify(deliveryLogFields('pull_request_review_comment', ID, raw))
    for (const word of ['someone', 'acme/app', 'secret-ish']) expect(line).not.toContain(word)
  })

  it('an event with no action (push) logs action null', () => {
    expect(deliveryLogFields('push', ID, JSON.stringify({ ref: 'refs/heads/main' }))).toEqual({ event: 'push', action: null, deliveryId: ID })
  })

  it('odd values read as unknown, never as raw text', () => {
    expect(deliveryLogFields('Pull Request<script>', 'not a guid!', JSON.stringify({ action: 'DROP TABLE x' }))).toEqual({ event: 'unknown', action: 'unknown', deliveryId: 'unknown' })
    expect(deliveryLogFields(undefined, null, 'not json')).toEqual({ event: 'unknown', action: null, deliveryId: 'unknown' })
  })
})

describe('the webhook logs each delivery after its signature is verified', () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/webhooks-github-indexer/index.ts'), 'utf8')
  it('one "github delivery" line through the existing logger, after verifySignature', () => {
    const call = src.indexOf("log.info('github delivery', deliveryLogFields(event, auditDeliveryId, raw));")
    expect(call).toBeGreaterThan(-1)
    expect(call).toBeGreaterThan(src.indexOf('if (!(await verifySignature(c.req.raw, raw)))'))
    // Before the first event branch, so every event type is logged.
    expect(call).toBeLessThan(src.indexOf("if (event === 'pull_request') {"))
  })
})
