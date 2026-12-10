/**
 * FILE: packages/server/src/__tests__/feature-board-forward.test.ts
 * PURPOSE: Feature requests (feature-board.ts, a retired page, MB-013) moved from `api` to
 *          `api-ext` in review r5 (2026-12-10) to keep `api` under its upload budget. `api` forwards
 *          every feature-board path; `api-ext` serves them; nothing else serves them twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FN = resolve(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(resolve(FN, rel), 'utf8')

describe('feature requests are served by api-ext, forwarded by api', () => {
  it('api forwards the group and no longer registers it', () => {
    const api = read('api/index.ts')
    expect(api).toContain("forwardToApiExt(['/v1/admin/feature-board', '/v1/admin/feature-board/*'])")
    expect(api).not.toContain('registerFeatureBoardRoutes')
  })

  it('api-ext registers it, and the group mounts under the forwarded prefix', () => {
    expect(read('api-ext/index.ts')).toContain('registerFeatureBoardRoutes(app)')
    expect(read('api/routes/feature-board.ts')).toContain("parent.route('/v1/admin/feature-board', featureBoardRoutes())")
  })
})
