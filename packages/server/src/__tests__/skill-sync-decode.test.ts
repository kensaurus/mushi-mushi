/**
 * skill-sync decodes GitHub's base64 blob content. Plain `atob` returns one
 * char per byte, so multi-byte UTF-8 ("—", "→", "…") was stored as mojibake.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'

vi.hoisted(() => {
  ;(globalThis as Record<string, unknown>).Deno = {
    serve: () => undefined,
    env: { get: () => undefined },
  }
})

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/embeddings.ts', () => ({ createEmbedding: async () => null }))
vi.mock('../../supabase/functions/_shared/secret-scan.ts', () => ({ scanForSecrets: () => [] }))

import { decodeBase64Utf8, readPackDetails } from '../../supabase/functions/skill-sync/index.ts'

/** Mirror GitHub: base64 of the UTF-8 bytes, wrapped at 60 chars with \n. */
function githubBase64(text: string): string {
  const b64 = Buffer.from(text, 'utf8').toString('base64')
  return b64.match(/.{1,60}/g)!.join('\n')
}

describe('decodeBase64Utf8', () => {
  it('round-trips multi-byte UTF-8 without mojibake', () => {
    const text = '---\nname: workflow-spec-tdd\ndescription: spec — TDD → ship… 日本語\n---\nbody'
    const out = decodeBase64Utf8(githubBase64(text))
    expect(out).toBe(text)
    expect(out).not.toContain('â')
  })

  it('keeps plain ASCII unchanged', () => {
    expect(decodeBase64Utf8(githubBase64('name: plain'))).toBe('name: plain')
  })

  it('ignores the newlines GitHub inserts into long payloads', () => {
    const text = 'x'.repeat(200) + ' — end'
    expect(decodeBase64Utf8(githubBase64(text))).toBe(text)
  })
})

describe('readPackDetails', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([['a private repo', 'app-token', 'Bearer app-token'], ['a public repo', null, undefined]])(
    'reads the version and the families of %s',
    async (_label, token, sent) => {
      const files: Record<string, string> = {
        pkg: '{"version":"2.15.0"}',
        index: '## Audit: inspect\n\n- `audit-ux`: looks at a page\n',
      }
      const calls: (string | undefined)[] = []
      vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
        calls.push(init.headers['Authorization'])
        return Response.json({ encoding: 'base64', content: githubBase64(files[url.split('/').pop()!]!) })
      })
      const blob = (path: string, sha: string) => ({ path, sha, type: 'blob' as const, url: '' })
      const reasons: string[] = []
      const pack = await readPackDetails('acme/skills', [blob('package.json', 'pkg'), blob('docs/SKILLS.md', 'index')], reasons, token)
      expect(reasons).toEqual([])
      expect(pack.version).toBe('2.15.0')
      expect([...(pack.categories?.keys() ?? [])]).toEqual(['audit-ux'])
      expect(calls).toEqual([sent, sent])
    },
  )
})
