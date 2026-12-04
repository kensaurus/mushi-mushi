// The live testers site serves the `_shell` page for every /apps/<slug>/
// (scripts/cloudfront-mushi-spa-router.js), so the page's route param is the
// placeholder and an app page loaded no app (F1, 2026-12-04). The slug must
// come from the address bar then. Run: node --test (Node strips the types).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appSlugFrom, PLACEHOLDER_SLUG } from './app-slug.ts'

const BASE = '/mushi-mushi/testers'

test('the shell page reads the real slug from the address bar', () => {
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/apps/glot-it/`), 'glot-it')
  // The router also serves the shell without the trailing slash.
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/apps/glot-it`), 'glot-it')
  // Any basePath (MUSHI_BASE_PATH), or none in local dev.
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, '/apps/my-app/'), 'my-app')
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/apps/my.app/index.html`), 'my.app')
})

test('an encoded slug is decoded once', () => {
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/apps/caf%C3%A9/`), 'café')
  assert.equal(appSlugFrom(undefined, `${BASE}/apps/50%25-off/`), '50%-off')
})

test('a real route param wins (a slug pre-rendered at build, or client navigation)', () => {
  assert.equal(appSlugFrom('mushi-mushi', `${BASE}/apps/_shell/`), 'mushi-mushi')
  assert.equal(appSlugFrom(['mushi-mushi'], '/'), 'mushi-mushi')
})

test('the shell opened directly names no app', () => {
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/apps/_shell/`), null)
  assert.equal(appSlugFrom(PLACEHOLDER_SLUG, `${BASE}/`), null)
  assert.equal(appSlugFrom(undefined, null), null)
})

test('the app page loads the slug from the address bar, not the raw route param', () => {
  const src = readFileSync(new URL('../app/apps/[slug]/AppDetailClient.tsx', import.meta.url), 'utf8')
  assert.match(src, /appSlugFrom\(\s*paramSlug,\s*window\.location\.pathname\s*\)/)
  assert.doesNotMatch(src, /fetchApp\(\s*params\.slug\s*\)|const slug = params\.slug/)
  const page = readFileSync(new URL('../app/apps/[slug]/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /import \{ PLACEHOLDER_SLUG \} from '..\/..\/..\/lib\/app-slug'/)
})
