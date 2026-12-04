// /roadmap with no app chosen used to load a made-up "demo" app and show an
// empty board (F2, 2026-12-04). It now lists the apps a tester can see, each
// linking to its own roadmap. Run: node --test (Node strips the types).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { roadmapHref, roadmapPickList, roadmapSlugFrom } from './roadmap.ts'

test('no app chosen means the pick list, never a default app', () => {
  assert.equal(roadmapSlugFrom(null), null)
  assert.equal(roadmapSlugFrom(''), null)
  assert.equal(roadmapSlugFrom('   '), null)
  assert.equal(roadmapSlugFrom(' glot-it '), 'glot-it')
})

test('each app links to its own roadmap', () => {
  assert.equal(roadmapHref('mushi-mushi'), '/roadmap/?app=mushi-mushi')
  assert.equal(roadmapHref('a b&c'), '/roadmap/?app=a%20b%26c')
})

test('the pick list is the marketplace apps, named, once each, by name', () => {
  const list = roadmapPickList([
    { slug: 'zeta', name: 'Zeta', tagline: '  ' },
    { slug: 'alpha', name: ' Alpha ', tagline: 'Learn Thai' },
    { slug: 'alpha', name: 'Alpha again' },
    { slug: 'no-name', name: '' },
    { name: 'No slug' },
    { slug: 42, name: 'Bad slug' },
  ])
  assert.deepEqual(list, [
    { slug: 'alpha', name: 'Alpha', tagline: 'Learn Thai' },
    { slug: 'no-name', name: 'no-name', tagline: null },
    { slug: 'zeta', name: 'Zeta', tagline: null },
  ])
})

test('the roadmap page shows "Pick an app" with no app, and on an unknown one', () => {
  const src = readFileSync(new URL('../app/roadmap/RoadmapClient.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\?\? 'demo'/, 'no made-up default app')
  assert.match(src, /roadmapSlugFrom\(searchParams\.get\('app'\)\)/)
  assert.match(src, /slug \? <AppRoadmap slug=\{slug\} \/> : <PickAnApp \/>/)
  assert.match(src, />Pick an app</)
  assert.match(src, /\/v1\/public\/marketplace\/apps/)
  assert.match(src, /href=\{roadmapHref\(a\.slug\)\}/)
  assert.match(src, /data-testid="roadmap-not-found"[\s\S]*<AppPickList \/>/)
})
