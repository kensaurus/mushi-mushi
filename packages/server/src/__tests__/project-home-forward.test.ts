/**
 * FILE: project-home-forward.test.ts
 * PURPOSE: Home's routes run in api-ext (api's deploy size limit, 2026-10-27), so
 *          `api` must forward every one of them. A route registered in
 *          project-home.ts but missing from the forward list answers 404 in
 *          production while every unit test passes (the live-site switch,
 *          2026-12-06).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

describe('api forwards every Home route to api-ext', () => {
  it('lists each path project-home.ts registers', () => {
    const routes = readFileSync(resolve(FUNCTIONS, 'api/routes/project-home.ts'), 'utf8')
    const paths = [...routes.matchAll(/app\.(?:get|post|put|patch|delete)\('([^']+)'/g)].map((m) => m[1])
    expect(paths.length).toBeGreaterThan(1)

    const api = readFileSync(resolve(FUNCTIONS, 'api/index.ts'), 'utf8')
    const forwarded = [...api.matchAll(/forwardToApiExt\(\[([^\]]*)\]\)/g)].flatMap((m) =>
      [...m[1].matchAll(/'([^']+)'/g)].map((p) => p[1]),
    )
    for (const path of paths) expect(forwarded, path).toContain(path)
  })
})
