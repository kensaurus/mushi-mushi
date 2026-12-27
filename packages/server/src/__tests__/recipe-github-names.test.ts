/**
 * FILE: packages/server/src/__tests__/recipe-github-names.test.ts
 * PURPOSE: listActionsNames asks GitHub for the secrets and the variables side by side: the names
 *          keep their order, and a refused read still throws, the secrets' own reason first.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))

let github: typeof import('../../supabase/functions/_shared/recipe-github.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  github = await import('../../supabase/functions/_shared/recipe-github.ts')
})
afterEach(() => vi.unstubAllGlobals())

const REPO = { ref: { owner: 'acme', repo: 'app' }, token: 't', repoUrl: 'https://github.com/acme/app', defaultBranchHint: 'main' } as never
const answer = (secrets: number, variables: number) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const kind = String(url instanceof Request ? url.url : url).includes('/actions/secrets') ? 'secrets' : 'variables'
    // The variables answer first.
    if (kind === 'secrets') await new Promise((r) => setTimeout(r, 5))
    return new Response(JSON.stringify({ [kind]: [{ name: `${kind}_A` }, { name: `${kind}_B` }] }), { status: kind === 'secrets' ? secrets : variables })
  }))

describe('listActionsNames', () => {
  it('lists the secrets, then the variables', async () => {
    answer(200, 200)
    await expect(github.listActionsNames(REPO)).resolves.toEqual(['secrets_A', 'secrets_B', 'variables_A', 'variables_B'])
  })

  it('throws when either is refused, and names the secrets first', async () => {
    answer(403, 500)
    await expect(github.listActionsNames(REPO)).rejects.toThrow('the token cannot list Actions secrets (403)')
    answer(200, 403)
    await expect(github.listActionsNames(REPO)).rejects.toThrow('the token cannot list Actions variables (403)')
  })
})
