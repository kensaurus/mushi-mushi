import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BUDGET_NOT_SCORED_NOTE, budgetNotScoredNote, changedPairKeys, NOT_CHECKED_FILE, NOT_CHECKED_NOTE, notCheckedReason, readScreens, samePictureReason, uploadCaptures, uploadParts } from './upload.js'
import type { SyncConfig } from './sync.js'

function png(width = 1080, height = 2400): Buffer {
  const b = Buffer.alloc(40)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

const dirs: string[] = []
function captures(screens: Record<string, Record<string, Buffer | string>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mushi-upload-'))
  dirs.push(dir)
  for (const [name, files] of Object.entries(screens)) {
    mkdirSync(join(dir, 'pages', name), { recursive: true })
    for (const [file, body] of Object.entries(files)) writeFileSync(join(dir, 'pages', name, file), body)
  }
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const cfg: SyncConfig = { apiKey: 'mk_test', projectId: '1a000000-0000-4000-8000-000000000000', endpoint: 'https://api.test', mode: 'local' }

describe('readScreens', () => {
  it('reads each screen, its shots and the words from its dump', () => {
    const dir = captures({
      welcome: { 'early.png': png(), 'settled.png': png(), 'window.xml': '<hierarchy><node text="Hello" clickable="false" bounds="[0,0][10,10]"/><node text="Start" clickable="true" bounds="[0,0][10,10]"/></hierarchy>' },
      checkout: { 'settled.png': png(), 'facts.json': JSON.stringify({ key: '/checkout', label: 'Checkout' }) },
      notes: { 'readme.txt': 'no screenshot here' },
    })
    const s = readScreens(dir, { scale: 2 })
    expect(s.map((x) => x.facts.key)).toEqual(['/checkout', '/welcome'])
    expect(s[1]!.shots).toEqual(['early', 'settled'])
    expect(s[1]!.facts).toMatchObject({ text: 'Hello\nStart', controls: ['Start'], viewport: { width: 540, height: 1200 } })
    expect(s[0]!.facts.label).toBe('Checkout')
  })

  it('keys screens by path, and by their own names when they share one (yen-yen facts.json, live 2026-11-30)', () => {
    const s = readScreens(captures({ '01-home': { 'settled.png': png(), 'facts.json': '{"key":"01-home","path":"/"}' }, '02-learn': { 'settled.png': png(), 'facts.json': '{"key":"02-learn","path":"/"}' }, about: { 'settled.png': png(), 'facts.json': '{"key":"x","path":"/about"}' } }))
    expect(s.map((x) => x.facts.key)).toEqual(['/01-home', '/02-learn', '/about'])
  })

  // 2026-12-05: blank yen-yen tab screens counted as distinct screens only because the clock moved.
  // Without a home screen, a picture match does not say which route opened, so a worded screen stays.
  it('counts two phone screens that differ only by the clock once, and keeps a worded screen', async () => {
    const { PNG } = await import('pngjs')
    const frame = (clockX: number) => {
      const p = new PNG({ width: 90, height: 200 })
      for (let y = 0; y < 200; y++) {
        for (let x = 0; x < 90; x++) {
          const i = (y * 90 + x) * 4
          p.data[i] = p.data[i + 1] = p.data[i + 2] = y >= 2 && y <= 10 && x >= clockX && x < clockX + 25 ? 255 : 200
          p.data[i + 3] = 255
        }
      }
      return PNG.sync.write(p)
    }
    const blank = '<hierarchy><node text="" content-desc="" class="android.widget.FrameLayout" package="app.yenyen" bounds="[0,0][90,200]"/></hierarchy>'
    const worded = '<hierarchy><node text="Save toward something big this year" class="android.widget.TextView" package="app.yenyen" bounds="[0,0][90,20]"/></hierarchy>'
    const s = readScreens(
      captures({
        plan: { 'settled.png': frame(0), 'window.xml': blank, 'facts.json': '{"key":"/plan","path":"/plan","label":"Plan"}' },
        budgets: { 'settled.png': frame(40), 'window.xml': blank, 'facts.json': '{"key":"/budgets","path":"/budgets","label":"Budgets"}' },
        goals: { 'settled.png': frame(0), 'window.xml': worded, 'facts.json': '{"key":"/goals","path":"/goals","label":"Goals"}' },
      }),
    )
    expect(s.map((x) => [x.facts.key, x.notChecked ?? null, x.missed ?? null])).toEqual([
      ['/budgets', null, null],
      ['/goals', null, null],
      ['/plan', samePictureReason('Budgets'), null],
    ])
  })

  // 2026-12-05 hhtp: an animated app never goes idle, so uiautomator writes no dump; every link that fell back to
  // the home screen read as its own screen. The upload's platform says it is a phone check.
  it('counts a phone screen with no dump by its picture when the upload says it is a phone check', async () => {
    const { PNG } = await import('pngjs')
    const frame = (clockX: number) => {
      const p = new PNG({ width: 90, height: 200 })
      for (let y = 0; y < 200; y++) {
        for (let x = 0; x < 90; x++) {
          const i = (y * 90 + x) * 4
          p.data[i] = p.data[i + 1] = p.data[i + 2] = y >= 2 && y <= 10 && x >= clockX && x < clockX + 25 ? 255 : y >= 90 && y <= 130 && x < 45 ? 40 : 200
          p.data[i + 3] = 255
        }
      }
      return PNG.sync.write(p)
    }
    const dir = captures({
      launch: { 'settled.png': frame(0), 'facts.json': '{"key":"/","path":"/","label":"Launch screen"}' },
      camera: { 'settled.png': frame(40), 'facts.json': '{"key":"/camera","path":"/camera","label":"Camera"}' },
    })
    // No words to compare: the picture alone never decides here. It goes to the server, which holds it
    // as "Looks like the launch screen"; "Same picture as" would strand it with no Score it anyway.
    expect(readScreens(dir, { phone: true }).map((x) => [x.facts.key, x.missed ?? null, x.notChecked ?? null])).toEqual([['/camera', null, null], ['/', null, null]])
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      bodies.push({ url, body })
      const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 })
      if (url.endsWith('/v1/ux/captures')) return ok({ runId: '20261207-010000-abcd', reservedUsd: null, uploads: [] })
      if (url.endsWith('/score')) return ok((body.facts as { key: string }).key === '/camera' ? { score: null, looksLikeHome: true } : { score: { overall: 7 } })
      return ok({ causes: [] })
    }) as unknown as typeof fetch
    const r = await uploadCaptures(cfg, { dir, platform: 'android', score: true, fetchImpl })
    expect(r.errors.filter((e) => e.includes('/camera:'))).toEqual([])
    const pages = bodies.find((b) => Array.isArray(b.body.pages) && b.body.status === 'done')!.body.pages as Array<{ facts: { key: string }; error?: string }>
    expect(pages.find((p) => p.facts.key === '/camera')!.error).toBe('Looks like the launch screen.')
    // Without the platform, a folder with no dump is not known to be a phone: nothing is matched.
    expect(readScreens(dir).map((x) => x.missed ?? null)).toEqual([null, null])
  })

  // Cheezu 2026-12-07: a deep link fell back to the home screen. The picture and the words are home's.
  // A screen that only shares the layout, and says something else, keeps its own review.
  it('a phone capture that lands on home under another name did not reach that screen', async () => {
    const { PNG } = await import('pngjs')
    const home = new PNG({ width: 90, height: 200 })
    for (let i = 0; i < home.data.length; i += 4) {
      home.data[i] = home.data[i + 1] = home.data[i + 2] = i % 40 < 20 ? 30 : 210
      home.data[i + 3] = 255
    }
    const pngBytes = PNG.sync.write(home)
    const homeText = 'What are you doing today? Pick one thing and start.'
    const s = readScreens(
      captures({
        launch: { 'settled.png': pngBytes, 'facts.json': JSON.stringify({ key: '/', path: '/', label: 'Launch screen', text: homeText, controls: ['Today'] }) },
        changelog: { 'settled.png': pngBytes, 'facts.json': JSON.stringify({ key: '/changelog', path: '/changelog', label: 'Changelog', text: homeText, controls: ['Today'] }) },
        open: { 'settled.png': pngBytes, 'facts.json': JSON.stringify({ key: '/open', path: '/open', label: 'Open', text: 'Open a direct chat with someone new today.', controls: ['Send'] }) },
      }),
      { phone: true },
    )
    const by = Object.fromEntries(s.map((x) => [x.facts.key, x.missed ?? null]))
    expect(by['/']).toBeNull()
    expect(by['/changelog']).toEqual({ deepLink: null })
    expect(by['/open']).toBeNull()
    expect(s.filter((x) => x.missed).every((x) => !x.notChecked)).toBe(true)
  })

  it('keeps a full app link that is not the screen key', async () => {
    const { PNG } = await import('pngjs')
    const home = new PNG({ width: 90, height: 200 })
    for (let i = 0; i < home.data.length; i += 4) {
      home.data[i] = home.data[i + 1] = home.data[i + 2] = 40
      home.data[i + 3] = 255
    }
    const pngBytes = PNG.sync.write(home)
    const s = readScreens(
      captures({
        launch: { 'settled.png': pngBytes, 'facts.json': JSON.stringify({ key: '/', path: '/', label: 'Launch screen', text: 'What are you doing today? Pick one.' }) },
        changelog: { 'settled.png': pngBytes, 'facts.json': JSON.stringify({ key: '/changelog', path: '/changelog', label: 'Changelog', link: 'cheezu://changelog', text: 'What are you doing today? Pick one.' }) },
      }),
      { phone: true },
    )
    expect(s.find((x) => x.facts.key === '/changelog')!.missed).toEqual({ deepLink: 'cheezu://changelog' })
  })

  it('refuses a folder without pages, a file that is not a PNG, and two screens with one key', () => {
    expect(() => readScreens(captures({}))).toThrow(/pages/)
    expect(() => readScreens(captures({ a: { 'settled.png': 'not a png' } }))).toThrow(/not a PNG.*PowerShell/)
    expect(() => readScreens(captures({ a: { 'settled.png': png(), 'facts.json': '{"key":"/same"}' }, b: { 'settled.png': png(), 'facts.json': '{"key":"/same"}' } }))).toThrow(/Two screens/)
  })
})

describe('uploadCaptures', () => {
  it('opens the run, PUTs each PNG to its signed URL, scores each screen, groups and closes the run', async () => {
    const dir = captures({ welcome: { 'settled.png': png() }, 'sign-up': { 'early.png': png(), 'settled.png': png() } })
    const calls: Array<{ url: string; method: string; body: unknown; headers?: HeadersInit }> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? '<png>' : null
      calls.push({ url, method: init.method ?? 'GET', body, headers: init.headers })
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status })
      if (url === 'https://api.test/v1/ux/captures') {
        const pages = (body as { pages: Array<{ facts: { key: string }; shots: string[] }> }).pages
        const uploads = pages.flatMap((p) => p.shots.map((s) => ({ page: p.facts.key, name: `${p.facts.key.slice(1)}/${s}.png`, signedUrl: `https://storage.test/${p.facts.key.slice(1)}/${s}.png` })))
        return ok({ runId: '20261127-100000-abcd', reservedUsd: 0.18, uploads }, 201)
      }
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) return ok({ score: { overall: 7 } })
      if (url.endsWith('/group')) return ok({ causes: [] })
      if (url.endsWith('/ux-scorecard/20261127-100000-abcd')) return ok({ id: 'x' })
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    const r = await uploadCaptures(cfg, { dir, platform: 'android', device: 'Pixel 8', source: 'adb', score: true, fetchImpl })
    expect(r).toMatchObject({ runId: '20261127-100000-abcd', pages: 2, uploaded: 3, reservedUsd: 0.18, scored: 2, mean: 7, errors: [] })
    const created = calls[0]!
    expect(created.body).toMatchObject({ platform: 'android', device: 'Pixel 8', source: 'adb' })
    const stored = calls.filter((c) => c.url.startsWith('https://storage.test/') && c.method === 'PUT')
    expect(stored).toHaveLength(3)
    // Storage keeps the Cache-Control it is sent; without it the console downloaded each picture again (egress, 2026-12-02).
    for (const put of stored) expect(put.headers).toEqual({ 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000' })
    const closed = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/ux-scorecard/20261127-100000-abcd'))!
    // A native run closes without a start_url, so it keeps the line the upload wrote.
    expect(closed.body).toMatchObject({ status: 'done', scored_by: 'server' })
    expect(closed.body).not.toHaveProperty('start_url')
  })

  it('files with --file, and a refused filing is said, never thrown: the scored, closed check stands', async () => {
    const dir = captures({ welcome: { 'settled.png': png() } })
    const run = (fileAnswer: Response) =>
      (async (url: string, init: RequestInit = {}) => {
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
        const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status })
        if (url === 'https://api.test/v1/ux/captures') {
          const pages = (body as { pages: Array<{ facts: { key: string }; shots: string[] }> }).pages
          return ok({ runId: '20261216-100000-abcd', reservedUsd: 0.13, uploads: pages.flatMap((p) => p.shots.map((s) => ({ page: p.facts.key, name: `w/${s}.png`, signedUrl: `https://storage.test/w/${s}.png` }))) }, 201)
        }
        if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
        if (url.endsWith('/score')) return ok({ score: { overall: 4 } })
        if (url.endsWith('/group')) return ok({ causes: [] })
        if (url.endsWith('/file')) return fileAnswer
        if (url.endsWith('/ux-scorecard/20261216-100000-abcd')) return ok({ id: 'x' })
        return new Response('{}', { status: 404 })
      }) as unknown as typeof fetch
    const filed = await uploadCaptures(cfg, { dir, platform: 'web', score: true, file: true, fetchImpl: run(new Response(JSON.stringify({ ok: true, data: { filed: [{ reportId: 'r1', patternKey: 'ux:a:b', title: 'T' }], updated: [], skipped: [] } }), { status: 200 })) })
    expect(filed.filed?.filed).toEqual([{ reportId: 'r1', patternKey: 'ux:a:b', title: 'T' }])
    expect(filed.errors).toEqual([])
    const refused = await uploadCaptures(cfg, { dir, platform: 'web', score: true, file: true, fetchImpl: run(new Response(JSON.stringify({ ok: false, error: { code: 'FORBIDDEN', message: 'no' } }), { status: 403 })) })
    expect(refused.scored).toBe(1)
    expect(refused.filed).toBeUndefined()
    expect(refused.errors).toEqual([expect.stringMatching(/^filing: /)])
  })

  it('keeps a screen the capture did not check with its picture, never scores it, and closes it with why (ADR 0113)', async () => {
    const why = 'The app showed Launch screen instead. It may need sign-in or onboarding first.'
    const dir = captures({
      '01-launch': { 'settled.png': png(), 'facts.json': '{"key":"/","path":"/","label":"Launch screen"}' },
      '02-settings-data': { 'settled.png': png(), 'facts.json': '{"key":"/settings/data","path":"/settings/data","label":"Settings data"}', [NOT_CHECKED_FILE]: `${why}\n` },
    })
    expect(readScreens(dir).map((s) => s.notChecked ?? null)).toEqual([null, why])
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ url, method: init.method ?? 'GET', body })
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status })
      if (url === 'https://api.test/v1/ux/captures') {
        const pages = (body as { pages: Array<{ facts: { key: string }; shots: string[] }> }).pages
        return ok({ runId: '20261204-150000-abcd', reservedUsd: 0.1, uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key}/settled.png`, signedUrl: `https://storage.test${p.facts.key}/settled.png` })) }, 201)
      }
      if (url.startsWith('https://storage.test')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) return ok({ score: { overall: 8 } })
      if (url.endsWith('/group')) return ok({ causes: [] })
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    const r = await uploadCaptures(cfg, { dir, platform: 'android', source: 'adb', score: true, fetchImpl })
    // Both pictures go up; only the checked screen is scored, and it is not compared with the gate it showed.
    expect(calls.filter((c) => c.url.startsWith('https://storage.test'))).toHaveLength(2)
    const scored = calls.filter((c) => c.url.endsWith('/score'))
    expect(scored.map((c) => (c.body as { facts: { key: string } }).facts.key)).toEqual(['/'])
    expect((scored[0]!.body as { other_pages: string[] }).other_pages).toEqual([])
    expect(r).toMatchObject({ pages: 2, scored: 1, errors: [] })
    const closed = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/ux-scorecard/20261204-150000-abcd'))!
    const pages = (closed.body as { pages: Array<{ facts: { key: string }; error?: string }> }).pages
    expect(pages.find((p) => p.facts.key === '/settings/data')!.error).toBe(`${NOT_CHECKED_NOTE}${why}`)
    expect(pages.find((p) => p.facts.key === '/')!.error).toBeUndefined()
  })

  it('reads a not-checked reason as one plain line, and none from an empty file', () => {
    expect(notCheckedReason('  The app showed\r\nHome   instead.\u0007 ')).toBe('The app showed Home instead.')
    expect(notCheckedReason('x'.repeat(400))).toHaveLength(300)
    expect(notCheckedReason(' \n ')).toBeNull()
    // The Screens page reads this prefix (the server's UX_NOT_CHECKED_NOTE).
    expect(NOT_CHECKED_NOTE).toBe('Not checked: ')
  })

  it("sends the build a worker's build.json names with the captures (live run 20261201-121935-ycxp had none)", async () => {
    const dir = captures({ welcome: { 'settled.png': png() } })
    // What packages/cli/src/worker/capture.ts writes after `dumpsys package <appId>`.
    writeFileSync(join(dir, 'build.json'), JSON.stringify({ capturedAt: '2026-12-01T12:26:59.000Z', appVersion: '2.3.1', buildNumber: '42', osVersion: 'Android 16', deviceModel: 'Android emulator' }))
    const bodies: unknown[] = []
    const progress: string[] = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      if (url === 'https://api.test/v1/ux/captures') {
        bodies.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ ok: true, data: { runId: '20261201-122659-wxyz', reservedUsd: null, uploads: [] } }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    await uploadCaptures(cfg, { dir, platform: 'android', source: 'adb', score: false, fetchImpl, onProgress: (m) => progress.push(m) })
    expect(bodies[0]).toMatchObject({ appVersion: '2.3.1', buildNumber: '42', osVersion: 'Android 16', deviceModel: 'Android emulator', capturedAt: '2026-12-01T12:26:59.000Z' })
    expect(progress[0]).toMatch(/version 2\.3\.1/)
  })

  it('sends each screen the shot_hash of its settled picture, so an unchanged screen keeps its score (two twm checks of one build, 2026-12-01, sent none)', async () => {
    const { PNG } = await import('pngjs')
    const picture = new PNG({ width: 18, height: 16 })
    for (let p = 0; p < picture.width * picture.height; p++) {
      picture.data[p * 4] = picture.data[p * 4 + 1] = picture.data[p * 4 + 2] = (p * 7) % 256
      picture.data[p * 4 + 3] = 255
    }
    const dir = captures({ welcome: { 'settled.png': PNG.sync.write(picture) } })
    const scored: Array<Record<string, unknown>> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 })
      if (url === 'https://api.test/v1/ux/captures') return ok({ runId: '20261202-100000-abcd', reservedUsd: null, uploads: [{ page: '/welcome', name: 'welcome/settled.png', signedUrl: 'https://storage.test/welcome/settled.png' }] })
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) {
        scored.push(JSON.parse(String(init.body)))
        return ok({ score: { overall: 7 } })
      }
      if (url.endsWith('/group')) return ok({ causes: [] })
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    await uploadCaptures(cfg, { dir, platform: 'android', score: true, fetchImpl })
    expect(scored).toHaveLength(1)
    expect(scored[0]!.shot_hash).toMatch(/^[0-9a-f]{16}$/)
  })

  // g17, hhtp 2026-12-05: the budget held for 1 screen, the capture took 25, and 23 came back as raw 402s.
  it("scores up to the run's budget, sends nothing after it ran out, and closes the rest with the budget's note", async () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const dir = captures(Object.fromEntries(names.map((n) => [n, { 'settled.png': png(), 'facts.json': JSON.stringify({ key: `/${n}`, path: `/${n}`, label: n.toUpperCase() }) }])))
    const scoreCalls: string[] = []
    let closing: Record<string, unknown> | null = null
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 })
      if (url === 'https://api.test/v1/ux/captures') return ok({ runId: '20261205-101037-33q5', reservedUsd: 0.13, uploads: names.map((n) => ({ page: `/${n}`, name: `${n}/settled.png`, signedUrl: `https://storage.test/${n}` })) })
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) {
        scoreCalls.push(String((JSON.parse(String(init.body)) as { facts: { key: string } }).facts.key))
        if (scoreCalls.length <= 2) return ok({ score: { overall: 8 } })
        return new Response(JSON.stringify({ ok: false, error: { code: 'RUN_BUDGET_SPENT', message: 'This check used all the AI budget held for it when it started.' } }), { status: 402 })
      }
      if (url.endsWith('/group')) return ok({ causes: [] })
      if (init.method === 'PUT') closing = JSON.parse(String(init.body)) as Record<string, unknown>
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    const r = await uploadCaptures(cfg, { dir, platform: 'android', score: true, concurrency: 1, fetchImpl })
    // Two scored, the third refused once (no retry), the last two never sent.
    expect(scoreCalls).toEqual(['/a', '/b', '/c'])
    expect(r.scored).toBe(2)
    expect(r.errors).toEqual(['3 screen(s) not scored: the AI budget held for this check covered 2. Press Score the rest on the Screen scores page to review them.'])
    const pages = (closing as unknown as { pages: Array<{ facts: { key: string }; error?: string }> }).pages
    expect(pages.filter((p) => p.error).map((p) => [p.facts.key, p.error])).toEqual([
      ['/c', budgetNotScoredNote(2)],
      ['/d', budgetNotScoredNote(2)],
      ['/e', budgetNotScoredNote(2)],
    ])
    // Word for word the server's note (UX_BUDGET_NOT_SCORED_NOTE): the Screens page reads its first words.
    expect(budgetNotScoredNote(2)).toBe('Not scored: the AI budget held for this check covered 2 screens.')
    expect(budgetNotScoredNote(1).startsWith(BUDGET_NOT_SCORED_NOTE)).toBe(true)
  })

  it('stops with the reason when the captures are not accepted', async () => {
    const dir = captures({ welcome: { 'settled.png': png() } })
    const fetchImpl = (async () => new Response(JSON.stringify({ ok: false, error: { code: 'RUN_BUDGET_RESERVED', message: 'This run needs up to $0.13 of AI budget' } }), { status: 402 })) as unknown as typeof fetch
    await expect(uploadCaptures(cfg, { dir, platform: 'ios', fetchImpl })).rejects.toThrow(/402.*AI budget/)
  })
})

describe('a check sent in parts (the console sends the same parts, 2026-12-04)', () => {
  const many = (n: number) => captures(Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${String(i).padStart(3, '0')}`, { 'settled.png': png() }])))

  it('splits into parts of 60, and one check takes at most 200 screens', () => {
    expect(uploadParts([...Array(130).keys()]).map((p) => p.length)).toEqual([60, 60, 10])
    expect(readScreens(many(130))).toHaveLength(130)
    expect(() => readScreens(many(201))).toThrow(/at most 200/)
  })

  it('sends 130 screens as one check: the first part holds every screen, the rest add to the same run, and it closes from the saved pages', async () => {
    const dir = many(130)
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      calls.push({ url, method: init.method ?? 'GET', body })
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status })
      if (url === 'https://api.test/v1/ux/captures') {
        const pages = (body as { pages: Array<{ facts: { key: string } }> }).pages
        const uploads = pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key.slice(1)}/settled.png`, signedUrl: `https://storage.test/${p.facts.key.slice(1)}` }))
        return ok({ runId: '20261204-130000-abcd', reservedUsd: body?.runId ? null : 6.5, uploads }, body?.runId ? 200 : 201)
      }
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) return ok({ score: { overall: 7 } })
      if (url.endsWith('/group')) return ok({ causes: [] })
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    const r = await uploadCaptures(cfg, { dir, platform: 'web', source: 'playwright', score: true, fetchImpl })
    const posts = calls.filter((c) => c.url === 'https://api.test/v1/ux/captures')
    expect(posts.map((c) => (c.body!.pages as unknown[]).length)).toEqual([60, 60, 10])
    expect(posts[0]!.body).toMatchObject({ totalPages: 130 })
    expect(posts[0]!.body!.runId).toBeUndefined()
    expect(posts.slice(1).every((c) => c.body!.runId === '20261204-130000-abcd' && c.body!.totalPages === undefined)).toBe(true)
    expect(calls.filter((c) => c.url.startsWith('https://storage.test/'))).toHaveLength(130)
    const closed = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/ux-scorecard/20261204-130000-abcd'))!
    expect(closed.body).toMatchObject({ status: 'done', fromSaved: true, pages: [] })
    expect(r).toMatchObject({ runId: '20261204-130000-abcd', pages: 130, uploaded: 130, scored: 130, reservedUsd: 6.5, errors: [] })
  })

  it('a check sent in parts names a screen that landed on home, and the link it recorded, apart from the pages', async () => {
    const { PNG } = await import('pngjs')
    const pic = new PNG({ width: 24, height: 40 })
    for (let i = 0; i < pic.data.length; i += 4) {
      pic.data[i] = pic.data[i + 1] = pic.data[i + 2] = 15
      pic.data[i + 3] = 255
    }
    const bytes = PNG.sync.write(pic)
    const screens: Record<string, Record<string, Buffer | string>> = {
      launch: { 'settled.png': bytes, 'facts.json': JSON.stringify({ key: '/', path: '/', label: 'Launch screen', text: 'Pick one.' }) },
      changelog: { 'settled.png': bytes, 'facts.json': JSON.stringify({ key: '/changelog', path: '/changelog', label: 'Changelog', link: 'cheezu://changelog', text: 'Pick one.' }) },
    }
    for (let i = 0; i < 59; i++) screens[`p${String(i).padStart(3, '0')}`] = { 'settled.png': png() }
    const dir = captures(screens)
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
      calls.push({ url, method: init.method ?? 'GET', body })
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: true, data }), { status })
      if (url === 'https://api.test/v1/ux/captures') {
        const pages = (body as { pages: Array<{ facts: { key: string } }> }).pages
        return ok({ runId: '20261207-010000-abcd', reservedUsd: null, uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key.replace(/^\//, '') || 'root'}/settled.png`, signedUrl: `https://storage.test/${p.facts.key}` })) }, 201)
      }
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) return ok({ score: { overall: 7 } })
      if (url.endsWith('/group')) return ok({ causes: [] })
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    await uploadCaptures(cfg, { dir, platform: 'android', score: true, fetchImpl })
    const closed = calls.find((c) => c.method === 'PUT' && c.url.includes('/ux-scorecard/'))!
    // Closing in parts sends no pages (so the server closes from what it holds) and the screens not reached apart.
    expect(closed.body).toMatchObject({ fromSaved: true, pages: [] })
    expect(closed.body!.notReached).toEqual([{ key: '/changelog', deepLink: 'cheezu://changelog' }])
    expect(calls.filter((c) => c.url.endsWith('/score')).some((c) => (c.body!.facts as { key: string }).key === '/changelog')).toBe(false)
  })
})

// ADR 0112: a fix's branch capture judges a changed base/head pair twice, before the run closes.
describe("a branch capture's second look", () => {
  it('pairs base and head by path and picks only pairs whose pictures differ', () => {
    expect(
      changedPairKeys([
        { key: '/__base__', hash: 'a' },
        { key: '/__head__', hash: 'a' },
        { key: '/__base__/settings', hash: 'b' },
        { key: '/__head__/settings', hash: 'c' },
        { key: '/__base__/me', hash: null },
        { key: '/__head__/me', hash: 'd' },
        { key: '/__head__/only-head', hash: 'e' },
        { key: '/plain', hash: 'f' },
      ]),
    ).toEqual(['/__base__/settings', '/__head__/settings', '/__base__/me', '/__head__/me'])
  })

  it('asks for confirm:true on both sides of a changed pair after scoring, and before it closes the run', async () => {
    const { PNG } = await import('pngjs')
    const pic = (seed: number) => {
      const p = new PNG({ width: 18, height: 16 })
      for (let i = 0; i < p.width * p.height; i++) {
        p.data[i * 4] = p.data[i * 4 + 1] = p.data[i * 4 + 2] = (i * seed) % 256
        p.data[i * 4 + 3] = 255
      }
      return PNG.sync.write(p)
    }
    const dir = captures({
      'base-01': { 'settled.png': pic(7), 'facts.json': JSON.stringify({ key: '/__base__/settings', path: '/settings' }) },
      'head-01': { 'settled.png': pic(13), 'facts.json': JSON.stringify({ key: '/__head__/settings', path: '/settings' }) },
      'base-02': { 'settled.png': pic(5), 'facts.json': JSON.stringify({ key: '/__base__', path: '/' }) },
      'head-02': { 'settled.png': pic(5), 'facts.json': JSON.stringify({ key: '/__head__', path: '/' }) },
    })
    const order: string[] = []
    const confirmed: string[] = []
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 })
      if (url === 'https://api.test/v1/ux/captures') {
        const keys = ['/__base__/settings', '/__head__/settings', '/__base__', '/__head__']
        return ok({ runId: '20261204-100000-abcd', reservedUsd: null, uploads: keys.map((k) => ({ page: k, name: `${k.slice(1)}/settled.png`, signedUrl: `https://storage.test/${k}` })) })
      }
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) {
        const body = JSON.parse(String(init.body)) as { facts: { key: string }; confirm?: boolean }
        if (body.confirm) confirmed.push(body.facts.key)
        order.push(body.confirm ? 'confirm' : 'score')
        return ok({ score: { overall: 6 } })
      }
      if (url.endsWith('/group')) {
        order.push('group')
        return ok({ causes: [] })
      }
      order.push(init.method ?? 'GET')
      return ok({ id: 'x' })
    }) as unknown as typeof fetch
    await uploadCaptures(cfg, { dir, platform: 'web', source: 'playwright', score: true, confirmChanged: true, fetchImpl })
    expect(confirmed.sort()).toEqual(['/__base__/settings', '/__head__/settings'])
    expect(order.lastIndexOf('confirm')).toBeLessThan(order.indexOf('group'))
  })

  describe('an "after" that shows what its "before" shows', () => {
    const facts = (side: string, path: string, more: object = {}) => JSON.stringify({ key: `/__${side}__${path}`, path, title: 'Settings', headings: ['Settings'], text: 'Checks: 7 of 7 passed', controls: ['Save'], ...more })
    /** Two pages, both sides each: /settings with the same picture, /me with another one. `answer` can refuse a screen. */
    async function run(headPage: object, answer: (key: string, sent: string[]) => { status: number; body: unknown } | null = () => null) {
      const { PNG } = await import('pngjs')
      const pic = (seed: number) => {
        const p = new PNG({ width: 18, height: 16 })
        for (let i = 0; i < p.width * p.height; i++) {
          p.data[i * 4] = p.data[i * 4 + 1] = p.data[i * 4 + 2] = (i * seed) % 256
          p.data[i * 4 + 3] = 255
        }
        return PNG.sync.write(p)
      }
      const dir = captures({
        'base-01': { 'settled.png': pic(7), 'facts.json': facts('base', '/settings', { text: 'Checks: 7 of 7 passed vdev (2026.12.14.1104)' }) },
        'base-02': { 'settled.png': pic(5), 'facts.json': facts('base', '/me') },
        'head-01': { 'settled.png': pic(7), 'facts.json': facts('head', '/settings', headPage) },
        'head-02': { 'settled.png': pic(13), 'facts.json': facts('head', '/me') },
      })
      const log: string[] = []
      const sent: string[] = []
      const fetchImpl = (async (url: string, init: RequestInit = {}) => {
        const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 })
        if (url === 'https://api.test/v1/ux/captures') return ok({ runId: '20261204-100000-abcd', reservedUsd: null, uploads: [] })
        if (url.endsWith('/group')) return ok({ causes: [] })
        if (!url.endsWith('/score')) return ok({ id: 'x' })
        const key = (JSON.parse(String(init.body)) as { facts: { key: string } }).facts.key
        log.push(`ask ${key}`)
        sent.push(key)
        await new Promise((r) => setTimeout(r, 5))
        log.push(`answer ${key}`)
        const other = answer(key, sent)
        return other ? new Response(JSON.stringify(other.body), { status: other.status }) : ok({ score: { overall: 6 } })
      }) as unknown as typeof fetch
      const result = await uploadCaptures(cfg, { dir, platform: 'web', source: 'playwright', score: true, concurrency: 4, fetchImpl })
      return { log, sent, result }
    }
    const SAME = { text: 'Checks: 7 of 7 passed vdev (2026.12.15.0932)' }

    it('is asked for once its before is answered; the other pages are not held up', async () => {
      const { log, result } = await run(SAME)
      expect(log.indexOf('ask /__head__/settings')).toBeGreaterThan(log.indexOf('answer /__base__/settings'))
      // /me changed, so both of its sides go out together as before.
      expect(log.slice(0, 3)).toEqual(['ask /__base__/settings', 'ask /__base__/me', 'ask /__head__/me'])
      expect(result.scored).toBe(4)
    })

    it('goes out beside its before when a word differs', async () => {
      const { log } = await run({ text: 'Checks: 6 of 7 passed vdev (2026.12.15.0932)' })
      expect(log.slice(0, 4)).toEqual(['ask /__base__/settings', 'ask /__base__/me', 'ask /__head__/settings', 'ask /__head__/me'])
    })

    it('is scored like any other when its before fails', async () => {
      const { sent, result } = await run(SAME, (key) => (key === '/__base__/settings' ? { status: 503, body: { error: { message: 'Retry in a minute.' } } } : null))
      expect(sent.filter((k) => k === '/__base__/settings')).toHaveLength(2)
      expect(sent.filter((k) => k === '/__head__/settings')).toHaveLength(1)
      expect(result.scored).toBe(3)
    })

    it('still gets its before’s score when another page spent the budget, and is not asked for when its before has none', async () => {
      const spent = { status: 402, body: { error: { code: 'RUN_BUDGET_SPENT', message: 'spent' } } }
      const other = await run(SAME, (key) => (key === '/__head__/me' ? spent : null))
      expect(other.sent).toContain('/__head__/settings')
      expect(other.result.scored).toBe(3)
      const own = await run(SAME, (key) => (key === '/__base__/settings' ? spent : null))
      expect(own.sent).not.toContain('/__head__/settings')
    })
  })
})
