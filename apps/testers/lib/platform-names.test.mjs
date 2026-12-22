// The marketplace showed the stored platform values ("ios", or "Ios" where CSS
// capitalised them). Every page now takes the name from the list it shares with
// the console's publishing form. Run: node --test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MARKETPLACE_PLATFORMS, platformLabel } from '../../../packages/brand/src/platforms.js'

test('every platform a listing can name has a written name', () => {
  assert.deepEqual(MARKETPLACE_PLATFORMS.map(platformLabel), ['Web', 'iOS', 'Android', 'Desktop'])
})

test('case does not matter, and an unknown platform is shown as it was sent', () => {
  assert.equal(platformLabel('IOS'), 'iOS')
  assert.equal(platformLabel('Apple Vision'), 'Apple Vision')
  assert.equal(platformLabel('constructor'), 'constructor')
})

const PAGES = {
  'the landing page': '../app/page.tsx',
  'the app list': '../app/apps/page.tsx',
  'an app page': '../app/apps/[slug]/AppDetailClient.tsx',
}

for (const [name, path] of Object.entries(PAGES)) {
  test(`${name} shows the written name on its platform chips`, () => {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.match(src, /from '@mushi-mushi\/brand\/platforms'/)
    const chips = src.match(/\.platforms\.map\(p => \([\s\S]*?\)\)\}/g) ?? []
    assert.equal(chips.length, 1)
    assert.match(chips[0], />\{platformLabel\(p\)\}</)
    // CSS capitalisation turns "iOS" into "IOS".
    assert.doesNotMatch(src, /\bcapitalize\b/)
  })
}

test('the platform filter offers the shared list and keeps the plain value in the address', () => {
  const src = readFileSync(new URL(PAGES['the app list'], import.meta.url), 'utf8')
  const filter = src.match(/\{MARKETPLACE_PLATFORMS\.map\(p => \([\s\S]*?\)\)\}/)?.[0] ?? ''
  assert.match(filter, /setFilter\('platform', p\)/)
  assert.match(filter, /\{platformLabel\(p\)\}/)
})
