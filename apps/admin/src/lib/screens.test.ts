import { describe, expect, it } from 'vitest'
import { crc32, groupScreens, keepShotUrls, pageKeyOf, readBuild, pngSize, prepareScreens, screenFacts, screenNameOf, screenSection, sectionLabel, zipName, zipStore } from './screens'

/** A minimal PNG header (signature + IHDR) of the given size, padded with `fill`. */
function png(width: number, height: number, fill = 0): Uint8Array {
  const b = new Uint8Array(64).fill(fill)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const dv = new DataView(b.buffer)
  dv.setUint32(8, 13)
  b.set([0x49, 0x48, 0x44, 0x52], 12)
  dv.setUint32(16, width)
  dv.setUint32(20, height)
  return b
}

function file(path: string, bytes: Uint8Array | string): File {
  const f = new File([bytes as BlobPart], path.split('/').pop()!, { type: typeof bytes === 'string' ? 'application/json' : 'image/png' })
  return Object.defineProperty(f, 'webkitRelativePath', { value: path })
}

describe('reading dropped screenshots', () => {
  it('reads a PNG size and refuses other bytes', () => {
    expect(pngSize(png(1080, 2400))).toEqual({ width: 1080, height: 2400 })
    expect(pngSize(new TextEncoder().encode('not a png at all, really not'))).toBeNull()
  })

  it('names a screen from the capture layout or a loose file', () => {
    expect(screenNameOf('caps/pages/learn-path/settled.png')).toEqual({ screen: 'learn-path', part: 'settled' })
    expect(screenNameOf('caps/pages/learn-path/facts.json')).toEqual({ screen: 'learn-path', part: 'facts' })
    expect(screenNameOf('shots/home.png')).toEqual({ screen: 'home', part: 'loose' })
    expect(screenNameOf('notes.txt')).toBeNull()
  })

  it('keeps the same picture once and reports the second', async () => {
    const a = png(1080, 2400, 1)
    const out = await prepareScreens([
      file('c/pages/home/settled.png', a),
      file('c/pages/again/settled.png', a),
      file('c/pages/words/settled.png', png(1080, 2400, 2)),
      file('c/pages/bad/settled.png', new TextEncoder().encode('x'.repeat(40))),
    ])
    // Name order: "again" is met first and kept; "home" is the same picture.
    expect(out.screens.map((x) => x.key)).toEqual(['/again', '/words'])
    expect(out.duplicates).toEqual([{ name: 'home', sameAs: 'again' }])
    expect(out.rejected).toEqual([{ name: 'bad', why: 'not a PNG' }])
    // Each kept screen carries its picture hash in the form the score cache takes (16 hex), so an identical picture keeps its score.
    for (const s of out.screens) expect(s.shotHash).toMatch(/^[0-9a-f]{16}$/)
    expect(out.screens[0]!.shotHash).not.toBe(out.screens[1]!.shotHash)
  })

  it("reads a screen's facts.json", async () => {
    const out = await prepareScreens([file('c/pages/home/settled.png', png(1080, 2400)), file('c/pages/home/facts.json', JSON.stringify({ key: '/', path: '/', label: 'Home' }))])
    expect(out.screens[0]!.facts).toMatchObject({ key: '/', path: '/', label: 'Home' })
  })

  it('keys a screen by its path, never a bare name the server cannot store (live 2026-11-30)', () => {
    // yen-yen's facts.json: key "01-home", path "/". The key went into ux_surfaces.path and broke its check.
    expect(screenFacts('01-home', { key: '01-home', path: '/' }, { width: 1080, height: 2400 }, 1).key).toBe('/')
    expect(screenFacts('01-home', { key: '01-home' }, { width: 1080, height: 2400 }, 1)).toMatchObject({ key: '/01-home', path: '/01-home' })
    expect(screenFacts('Sign up', null, { width: 1080, height: 2400 }, 1).key).toBe('/Sign-up')
  })

  it("keeps the settle time and console errors facts.json measured", () => {
    const f = screenFacts('home', { path: '/', settleMs: 812, consoleErrors: 3 }, { width: 390, height: 844 }, 1)
    expect(f.settleMs).toBe(812)
    expect(f.consoleErrors).toBe(3)
    expect(screenFacts('home', { settleMs: -1 as number }, { width: 390, height: 844 }, 1).settleMs).toBeNull()
  })

  it('keys a screen the way the server does, so its upload URL matches', () => {
    expect(pageKeyOf('01-home')).toBe('/01-home')
    expect(pageKeyOf('/team/?utm=x&view=sso#top')).toBe('/team?view=sso')
    expect(pageKeyOf('/')).toBe('/')
  })

  it('gives screens that share a path their own names, then -2, never #2', async () => {
    const out = await prepareScreens([
      file('c/pages/01-home/settled.png', png(390, 844, 1)),
      file('c/pages/01-home/facts.json', JSON.stringify({ key: '01-home', path: '/' })),
      file('c/pages/02-learn/settled.png', png(390, 844, 2)),
      file('c/pages/02-learn/facts.json', JSON.stringify({ key: '02-learn', path: '/' })),
      file('c/pages/03-team/settled.png', png(390, 844, 3)),
      file('c/pages/03-team/facts.json', JSON.stringify({ path: '/team?id=1' })),
      file('c/pages/04-team/settled.png', png(390, 844, 4)),
      file('c/pages/04-team/facts.json', JSON.stringify({ path: '/team?id=2' })),
    ])
    const keys = out.screens.map((x) => x.key)
    expect(keys).toEqual(['/01-home', '/02-learn', '/03-team', '/04-team'])
    expect(keys.some((k) => k.includes('#'))).toBe(false)
    expect(out.screens.every((x) => x.facts.key === x.key)).toBe(true)
  })

  it('adds -2 on the path when two screens still share a key', async () => {
    // "x" and "x " both read as /x, by path and by name.
    const out = await prepareScreens([
      file('c/pages/x/settled.png', png(390, 844, 1)),
      file('c/pages/x/facts.json', JSON.stringify({ path: '/x' })),
      file('c/pages/x /settled.png', png(390, 844, 2)),
      file('c/pages/x /facts.json', JSON.stringify({ path: '/x' })),
    ])
    expect(out.screens.map((x) => x.key)).toEqual(['/x', '/x-2'])
  })

  it("reads the build a capture wrote (build.json), and drops what does not look right", async () => {
    const out = await prepareScreens([
      file('c/build.json', JSON.stringify({ appVersion: '1.117.0', buildNumber: 1117, otaId: 'ota.429', commitSha: 'nothex', envUrl: 'ftp://x' })),
      file('c/pages/home/settled.png', png(390, 844)),
    ])
    expect(out.build).toMatchObject({ appVersion: '1.117.0', buildNumber: '1117', otaId: 'ota.429' })
    expect(out.build.commitSha).toBeUndefined()
    expect(out.build.envUrl).toBeUndefined()
    expect(out.build.capturedAt).toMatch(/^\d{4}-/)
    expect(readBuild({ appVersion: 'a\nb',osVersion: 'Android 15' })).toEqual({ osVersion: 'Android 15' })
  })

  it('fills facts from the picture, in points, within the server limits', () => {
    const f = screenFacts('learn-path', { headings: ['x'.repeat(300)], controls: ['y'.repeat(200)] }, { width: 1080, height: 2400 }, 2.625)
    expect(f.path).toBe('/learn-path')
    expect(f.viewport).toEqual({ width: 411, height: 914 })
    expect(f.headings[0]).toHaveLength(200)
    expect(f.controls[0]).toHaveLength(120)
  })
})

describe('the screens map', () => {
  it('keeps a section of several screens as its own row and puts one-screen sections in Pages, home first', () => {
    const g = groupScreens([{ key: '/practice?tab=path' }, { key: '/chat' }, { key: '/' }, { key: '/practice/tone-training' }])
    expect(g.map((x) => x.section)).toEqual(['pages', 'practice'])
    expect(g[0]!.items.map((i) => i.key)).toEqual(['/', '/chat'])
    expect(g[1]!.items).toHaveLength(2)
    expect(screenSection('/culture/wai-greeting')).toBe('culture')
  })

  it('groups screens the capture did not reach into one row, even a single one', () => {
    const g = groupScreens([
      { key: '/' },
      { key: '/changelog', group: 'not-reached' },
      { key: '/open', group: 'not-reached' },
    ])
    expect(g.map((x) => x.section)).toEqual(['pages', 'not-reached'])
    expect(g.at(-1)!.items.map((i) => i.key)).toEqual(['/changelog', '/open'])
    const one = groupScreens([{ key: '/' }, { key: '/frame', group: 'not-reached' }])
    expect(one.map((x) => x.section)).toEqual(['pages', 'not-reached'])
    expect(one.at(-1)!.items.map((i) => i.key)).toEqual(['/frame'])
    expect(sectionLabel('not-reached')).toBe("Didn't reach")
    const both = groupScreens([{ key: '/frame', group: 'not-reached' }, { key: '/open', group: 'looks-like-home' }, { key: '/' }])
    expect(both.map((x) => x.section)).toEqual(['pages', 'looks-like-home', 'not-reached'])
  })

  it('gives each screen a file name a zip can hold', () => {
    expect(zipName('/practice?tab=path')).toBe('practice-tab-path.png')
    expect(zipName('/')).toBe('home.png')
  })

  it('keeps a picture URL across reloads while it has time left, so the browser does not download it again (egress 2026-12-02)', () => {
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
    const signed = (path: string, exp: number, n: number) => `https://s.test/storage/v1/object/sign/ux-captures/${path}?token=${b64({ alg: 'HS256' })}.${b64({ exp, n })}.sig`
    const t0 = 1_800_000_000_000
    const exp = t0 / 1000 + 3600
    const ended = (now: number) => ({ ended: true, now })
    const first = keepShotUrls({ '/': signed('p/r1/scorecard/root/settled.png', exp, 1) }, ended(t0))!
    // 40 minutes on, the server signs again: the page keeps the first URL (20 minutes left).
    const again = keepShotUrls({ '/': signed('p/r1/scorecard/root/settled.png', exp + 2400, 2) }, ended(t0 + 40 * 60_000))!
    expect(again['/']).toBe(first['/'])
    // 55 minutes on, under 10 minutes left: the new URL is taken.
    const later = signed('p/r1/scorecard/root/settled.png', exp + 3300, 3)
    expect(keepShotUrls({ '/': later }, ended(t0 + 55 * 60_000))!['/']).toBe(later)
    // Another check's picture of the same page is its own object.
    const other = signed('p/r2/scorecard/root/settled.png', exp, 4)
    expect(keepShotUrls({ '/': other }, ended(t0))!['/']).toBe(other)
    expect(keepShotUrls(undefined, ended(t0))).toBeUndefined()
  })

  it('never keeps a running check\'s picture URL: a page captured again under the same name must show the new picture', () => {
    const url = (n: number) => `https://s.test/storage/v1/object/sign/ux-captures/p/r9/scorecard/root/settled.png?token=a.b${n}.c`
    const t0 = 1_800_000_000_000
    expect(keepShotUrls({ '/': url(1) }, { ended: false, now: t0 })!['/']).toBe(url(1))
    // A re-capture is signed again: the new URL is shown, nothing was kept from the running check.
    expect(keepShotUrls({ '/': url(2) }, { ended: false, now: t0 + 60_000 })!['/']).toBe(url(2))
    // Once the check ends, the URL the page holds then is the one kept.
    expect(keepShotUrls({ '/': url(3) }, { ended: true, now: t0 + 120_000 })!['/']).toBe(url(3))
    expect(keepShotUrls({ '/': url(4) }, { ended: true, now: t0 + 180_000 })!['/']).toBe(url(3))
  })
})

describe('the zip writer', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789')).toString(16)).toBe('cbf43926')
  })

  it('writes a stored zip whose entries, directory and end record agree', () => {
    const data = new TextEncoder().encode('hello screens')
    const z = zipStore([{ name: 'home.png', data }, { name: 'chat.png', data }])
    const dv = new DataView(z.buffer)
    expect(dv.getUint32(0, true)).toBe(0x04034b50)
    const end = z.length - 22
    expect(dv.getUint32(end, true)).toBe(0x06054b50)
    expect(dv.getUint16(end + 10, true)).toBe(2)
    const cenOffset = dv.getUint32(end + 16, true)
    expect(dv.getUint32(cenOffset, true)).toBe(0x02014b50)
    expect(dv.getUint32(cenOffset + 16, true)).toBe(crc32(data))
  })
})
