/**
 * FILE: api-bundle-goal-steps.test.ts
 * PURPOSE: `api` sits within ~20 KB of its 4.54 MB upload budget, so the starting point's code
 *          (ADR 0128) stays out of it: goal-steps.ts serves Home (api-ext) and the sign-up to A1
 *          median by goal serves Growth (api-repo since 2026-12-17; api-more before). api once bundled both through
 *          activation-steps(-load).ts, and its headroom fell under the 20,480 B floor
 *          (lead, 2026-12-07). Uses the deploy script's own upload graph.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { functionUploadFiles, functionUploadRoots } from '../../../../scripts/deploy-edge-function.mjs'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

function uploadedFiles(slug: string): string[] {
  const dir = join(FUNCTIONS, slug)
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  const files: string[] = functionUploadFiles(functionUploadRoots(walk(dir), join(dir, 'index.ts')))
  return files.map((f) => relative(FUNCTIONS, f).split(sep).join('/'))
}

describe('the starting point stays out of api', () => {
  it('api uploads neither goal-steps nor the by-goal median', () => {
    const api = uploadedFiles('api')
    expect(api.length).toBeGreaterThan(100)
    expect(api).not.toContain('_shared/goal-steps.ts')
    expect(api).not.toContain('_shared/goal-steps-load.ts')
    expect(api).not.toContain('_shared/signup-to-a1-load.ts')
  })

  it('Home (api-ext) and Growth (api-repo) still carry them', () => {
    expect(uploadedFiles('api-ext')).toContain('_shared/goal-steps.ts')
    expect(uploadedFiles('api-repo')).toContain('_shared/signup-to-a1-load.ts')
  })
})
