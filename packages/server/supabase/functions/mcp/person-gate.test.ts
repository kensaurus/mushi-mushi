/**
 * FILE: packages/server/supabase/functions/mcp/person-gate.test.ts
 * PURPOSE: The hosted MCP's in-client confirmation for merge_fix and
 *          dispatch_fix (person-gate.ts, ADR 0088): first call asks; only an
 *          accept + confirm=true for exactly this action, target and key
 *          yields a signed person confirmation the api accepts; decline,
 *          cancel, another target, another key, a forged or replayed
 *          requestState never do; and a 409 APPROVAL_REQUIRED becomes a
 *          plain result with the console link. Pure: Web Crypto only.
 */

import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { createRequestStateCodec } from '../_shared/mcp-mrtr.ts'
import { signPersonConfirmation, verifyPersonConfirmation } from '../_shared/person-confirmation.ts'
import {
  approvalFromErrorData,
  approvalRequiredData,
  clientDeclaresElicitation,
  evaluatePersonGate,
  personGateTarget,
  type PersonGatePayload,
} from './person-gate.ts'

const SECRET = 'unit-test-secret-do-not-use'
const KEY = 'key-1'
const FIX = '3000000f-0000-4000-8000-0000000000aa'

function setup() {
  const codec = createRequestStateCodec<PersonGatePayload>({ secret: SECRET })
  const sign = (input: { action: 'fix_merge' | 'fix_dispatch'; target: string; keyId: string }) =>
    signPersonConfirmation(input, { secret: SECRET })
  return { codec, sign }
}

const mergeGate = personGateTarget('merge_fix', { fixId: FIX })!

async function ask(codec: ReturnType<typeof setup>['codec'], sign: ReturnType<typeof setup>['sign'], keyId = KEY) {
  const first = await evaluatePersonGate({ gate: mergeGate, keyId, params: {}, codec, sign })
  assertEquals(first.kind, 'ask')
  return (first as { result: { requestState: string } }).result.requestState
}

const accept = { confirm: { action: 'accept', content: { confirm: true } } }

Deno.test('targets: merge_fix names the fix, dispatch_fix the report; other tools and missing ids are not gated', () => {
  assertEquals(mergeGate.action, 'fix_merge')
  assertStringIncludes(mergeGate.question, FIX)
  const dispatch = personGateTarget('dispatch_fix', { reportId: 'r-1' })!
  assertEquals([dispatch.action, dispatch.target], ['fix_dispatch', 'r-1'])
  assertStringIncludes(dispatch.question, 'r-1')
  assertEquals(personGateTarget('merge_fix', {}), null)
  assertEquals(personGateTarget('transition_status', { reportId: 'r-1' }), null)
})

Deno.test('elicitation capability: only an object counts', () => {
  assert(clientDeclaresElicitation({ elicitation: {} }))
  assert(!clientDeclaresElicitation({}))
  assert(!clientDeclaresElicitation({ elicitation: true }))
  assert(!clientDeclaresElicitation(undefined))
})

Deno.test('first call asks one plain question with a signed requestState', async () => {
  const { codec, sign } = setup()
  const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: {}, codec, sign })
  assertEquals(out.kind, 'ask')
  const result = (out as { result: Record<string, any> }).result
  assertEquals(result.resultType, 'input_required')
  assertEquals(result.inputRequests.confirm.method, 'elicitation/create')
  assertStringIncludes(result.inputRequests.confirm.params.message, FIX)
  assert(typeof result.requestState === 'string')
})

Deno.test('accept + confirm=true ⇒ a confirmation the api verifies for exactly this fix and key', async () => {
  const { codec, sign } = setup()
  const state = await ask(codec, sign)
  const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: state, inputResponses: accept }, codec, sign })
  assertEquals(out.kind, 'confirmed')
  const token = (out as { confirmation: string }).confirmation
  const opts = { secret: SECRET }
  assert(await verifyPersonConfirmation(token, { action: 'fix_merge', target: FIX, keyId: KEY }, opts))
  // Single use, and never for another fix, key or action.
  const again = await signPersonConfirmation({ action: 'fix_merge', target: FIX, keyId: KEY }, opts)
  assert(!(await verifyPersonConfirmation(again, { action: 'fix_merge', target: 'other-fix', keyId: KEY }, opts)))
  const third = await signPersonConfirmation({ action: 'fix_merge', target: FIX, keyId: KEY }, opts)
  assert(!(await verifyPersonConfirmation(third, { action: 'fix_merge', target: FIX, keyId: 'key-2' }, opts)))
  const fourth = await signPersonConfirmation({ action: 'fix_merge', target: FIX, keyId: KEY }, opts)
  assert(!(await verifyPersonConfirmation(fourth, { action: 'fix_dispatch', target: FIX, keyId: KEY }, opts)))
})

Deno.test('decline, cancel or confirm=false ⇒ declined, nothing signed', async () => {
  const { codec, sign } = setup()
  for (const answer of [
    { action: 'decline' },
    { action: 'cancel' },
    { action: 'accept', content: { confirm: false } },
  ]) {
    const state = await ask(codec, sign)
    const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: state, inputResponses: { confirm: answer } }, codec, sign })
    assertEquals(out.kind, 'declined')
    assertStringIncludes(String((out as { result: Record<string, unknown> }).result.message), 'Nothing was merged')
  }
})

Deno.test('a requestState for another key or target is refused; a replay is refused; a forged one is refused', async () => {
  const { codec, sign } = setup()
  const otherKeyState = await ask(codec, sign, 'key-2')
  const wrongKey = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: otherKeyState, inputResponses: accept }, codec, sign })
  assertEquals(wrongKey.kind, 'error')

  const state = await ask(codec, sign)
  const otherFix = personGateTarget('merge_fix', { fixId: 'other-fix' })!
  const wrongTarget = await evaluatePersonGate({ gate: otherFix, keyId: KEY, params: { requestState: state, inputResponses: accept }, codec, sign })
  assertEquals(wrongTarget.kind, 'error')

  const fresh = await ask(codec, sign)
  const once = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: fresh, inputResponses: accept }, codec, sign })
  assertEquals(once.kind, 'confirmed')
  const replay = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: fresh, inputResponses: accept }, codec, sign })
  assertEquals(replay.kind, 'error')

  const forged = createRequestStateCodec<PersonGatePayload>({ secret: 'not-the-secret' })
  const fake = await forged.sign({ kind: 'person_confirm', action: 'fix_merge', target: FIX, keyId: KEY })
  const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: fake, inputResponses: accept }, codec, sign })
  assertEquals(out.kind, 'error')
})

Deno.test('the requestState is not a person confirmation, and no answer asks again', async () => {
  const { codec, sign } = setup()
  const state = await ask(codec, sign)
  assert(!(await verifyPersonConfirmation(state, { action: 'fix_merge', target: FIX, keyId: KEY }, { secret: SECRET })))
  const state2 = await ask(codec, sign)
  const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: state2 }, codec, sign })
  assertEquals(out.kind, 'ask')
})

Deno.test('another gate\'s requestState (the voice gate\'s) means this question was not asked yet', async () => {
  const { codec, sign } = setup()
  const voice = createRequestStateCodec<Record<string, unknown>>({ secret: SECRET })
  const voiceState = await voice.sign({ kind: 'voice_confirm', sessionId: 's', projectId: 'p', reportId: 'r-1' })
  const dispatch = personGateTarget('dispatch_fix', { reportId: 'r-1' })!
  const out = await evaluatePersonGate({ gate: dispatch, keyId: KEY, params: { requestState: voiceState, inputResponses: accept }, codec, sign })
  assertEquals(out.kind, 'ask')
})

Deno.test('no signing secret ⇒ unavailable (the console approval takes over)', async () => {
  const { codec } = setup()
  const state = await (async () => {
    const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: {}, codec, sign: async () => null })
    return (out as { result: { requestState: string } }).result.requestState
  })()
  const out = await evaluatePersonGate({ gate: mergeGate, keyId: KEY, params: { requestState: state, inputResponses: accept }, codec, sign: async () => null })
  assertEquals(out.kind, 'unavailable')
})

Deno.test('APPROVAL_REQUIRED data ⇒ a plain result with the link and get_approval', () => {
  const approval = approvalFromErrorData({
    code: 'APPROVAL_REQUIRED',
    approval: { id: 'a-1', kind: 'fix_merge', status: 'pending', url: 'https://console.test/approvals?id=a-1', expiresAt: '2026-12-03T00:00:00Z' },
  })!
  assertEquals(approval.id, 'a-1')
  const data = approvalRequiredData('merge_fix', approval)
  assertEquals(data.status, 'approval_required')
  assertStringIncludes(String(data.message), 'https://console.test/approvals?id=a-1')
  assertStringIncludes(String(data.message), 'get_approval')
  assertEquals(approvalFromErrorData({ code: 'REVIEW_HOLD' }), null)
})
