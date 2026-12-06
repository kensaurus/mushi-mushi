/**
 * FILE: packages/server/src/__tests__/api-contract-item.test.ts
 * PURPOSE: The API contract item of Mushi check (release flag
 *          pr_check_api_contract): a breaking change in this head's spec
 *          check holds; no result for this head is an advisory Not checked;
 *          no spec set up, or no API file changed, is nothing to check.
 *          Fixtures are synthetic.
 */

import { describe, expect, it } from 'vitest'
import { apiContractItem, isApiPath } from '../../supabase/functions/_shared/api-contract-item.ts'
import { conclusionFor, evaluatePrCheck } from '../../supabase/functions/_shared/pr-check.ts'
import { QUALITY_POLICY_DEFAULTS } from '../../supabase/functions/_shared/quality-gate.ts'

const route = { filename: 'server/routes/items.ts', patch: '@@ -1 +1 @@\n+export const x = 1', head: null }
const ui = { filename: 'docs/readme.md', patch: '@@ -1 +1 @@\n+hi', head: null }

describe('which files are the API', () => {
  it('route folders and OpenAPI specs, not tests', () => {
    for (const p of ['server/routes/items.ts', 'src/api/v1/items.ts', 'app/controllers/items_controller.rb', 'openapi.yaml', 'docs/swagger.json']) expect(isApiPath(p), p).toBe(true)
    for (const p of ['src/api/__tests__/items.test.ts', 'src/components/Item.tsx', 'README.md', 'src/lib/apiClient.ts']) expect(isApiPath(p), p).toBe(false)
  })
})

describe('apiContractItem', () => {
  it('a removed endpoint is a breaking change: Needs you, listed', () => {
    const item = apiContractItem([route], { state: 'result', breaking: [{ rule: 'api-path-removed-without-deprecation', message: 'api path removed without deprecation', where: 'GET /v1/items' }] })
    expect(item).toMatchObject({ status: 'fail', label: 'API contract: 1 breaking change' })
    expect(item.detail).toContain('GET /v1/items')
    expect(item.hits?.[0]).toMatchObject({ rule: 'api-path-removed-without-deprecation', file: 'GET /v1/items' })
  })

  it('an added optional field (no breaking finding) passes', () => {
    expect(apiContractItem([route], { state: 'result', breaking: [] })).toMatchObject({ status: 'pass' })
  })

  it('API files changed with no result for this head: advisory Not checked, never a stop', () => {
    const item = apiContractItem([route], { state: 'missing', why: 'No result yet.' })
    expect(item).toMatchObject({ status: 'not_checked', advisory: true })
    const r = evaluatePrCheck({ files: [route], filesComplete: true, screens: { state: 'none', why: '' }, policy: { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' }, apiContract: { state: 'missing', why: 'No result yet.' } })
    expect(r.outcome).toBe('not_checked')
    expect(conclusionFor(r.outcome, 'block', null, true)).toBe('neutral')
  })

  it('no spec set up for the app: nothing to check, said so; it never blocks', () => {
    const item = apiContractItem([route], { state: 'no_spec' })
    expect(item).toMatchObject({ status: 'not_needed', label: 'API contract: no API spec set up' })
  })

  it('no API file changed: nothing to check, whatever the spec check said', () => {
    expect(apiContractItem([ui], { state: 'result', breaking: [{ rule: 'x', message: 'y', where: null }] }).status).toBe('not_needed')
    expect(apiContractItem([ui], { state: 'missing', why: 'x' }).status).toBe('not_needed')
  })

  it('in the check: a breaking change holds; the item is absent when the flag is off', () => {
    const policy = { ...QUALITY_POLICY_DEFAULTS, prCheckMode: 'block' as const }
    const held = evaluatePrCheck({ files: [route], filesComplete: true, screens: { state: 'none', why: '' }, policy, apiContract: { state: 'result', breaking: [{ rule: 'r', message: 'request property removed', where: 'POST /v1/items' }] } })
    expect(held.outcome).toBe('hold')
    const off = evaluatePrCheck({ files: [route], filesComplete: true, screens: { state: 'none', why: '' }, policy })
    expect(off.checks.some((c) => c.id === 'api_contract')).toBe(false)
  })
})
