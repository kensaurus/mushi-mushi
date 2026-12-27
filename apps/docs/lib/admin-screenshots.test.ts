/**
 * The clip at the top of an admin docs page links to the page it shows. The
 * link must open a page the console has, and at its present address: a page
 * that moved into a hub (Team, Health, Fixes, All apps) is linked as a view of
 * that hub, not through the redirect from its old address.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ADMIN_SCREENSHOTS } from '../data/admin-screenshots'

const DOCS = join(dirname(fileURLToPath(import.meta.url)), '..')
const ADMIN = join(DOCS, '..', 'admin', 'src')

const app = readFileSync(join(ADMIN, 'App.tsx'), 'utf8')
const hubs = readFileSync(join(ADMIN, 'lib', 'pageHubs.ts'), 'utf8')

const consolePaths = new Set([...app.matchAll(/path="(\/[^":*]*)"/g)].map((m) => m[1]))
const movedPaths = new Set([...hubs.matchAll(/legacyPath: '([^']+)'/g)].map((m) => m[1]))
const hubViews = new Map(
  hubs
    .split('export const ')
    .map((block) => [
      /^  path: '([^']+)'/m.exec(block)?.[1] ?? '',
      [...block.matchAll(/\{ id: '([^']+)'/g)].map((m) => m[1]),
    ] as const)
    .filter(([path]) => path !== ''),
)
/** Pages without an address of their own: an old one that only redirects. */
const RETIRED = new Set(['marketplace'])

describe('admin docs clips', () => {
  it('reads the console routes and hubs', () => {
    expect(consolePaths.has('/dashboard')).toBe(true)
    expect(hubViews.get('/team')).toContain('billing')
    expect(movedPaths.has('/billing')).toBe(true)
  })

  it.each(Object.entries(ADMIN_SCREENSHOTS))('%s links to a page the console has', (page, entry) => {
    const [path, query = ''] = entry.route.split('?')
    const view = new URLSearchParams(query).get('view')
    expect(consolePaths.has(path) || hubViews.has(path), entry.route).toBe(true)
    if (view) expect(hubViews.get(path), entry.route).toContain(view)
    if (!RETIRED.has(page)) {
      expect(movedPaths.has(path), `${entry.route} moved into a hub`).toBe(false)
      expect(app, entry.route).not.toContain(`<RetiredPageRedirect path="${path}" />`)
    }
  })

  it.each(Object.entries(ADMIN_SCREENSHOTS))('%s has its picture', (_page, entry) => {
    for (const file of [entry.image, entry.light ?? entry.image]) {
      expect(existsSync(join(DOCS, '..', '..', 'docs', 'screenshots', file)), file).toBe(true)
    }
  })

  it('pages without a clip of their own ask for none', () => {
    const asked = readdirSync(join(DOCS, 'content', 'admin'))
      .filter((file) => file.endsWith('.mdx'))
      .flatMap((file) => [
        ...readFileSync(join(DOCS, 'content', 'admin', file), 'utf8').matchAll(/<AdminDocHero page="([^"]+)"/g),
      ].map((m) => m[1]))
    // Each picture has its page and each page its picture: a tag without an entry shows nothing.
    expect(asked.sort()).toEqual(Object.keys(ADMIN_SCREENSHOTS).sort())
    for (const page of ['realtime', 'sdk-health', 'users', 'docs-bridge', 'experiments']) {
      expect(asked, page).not.toContain(page)
    }
  })
})
