// SPDX-License-Identifier: MIT
/**
 * A run mirrored to the console over real HTTP: what the console holds at the end when an upload
 * fails, a picture is gone, the key expired, or a second process (Resume, Open draft PR) syncs again.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveState, type RunState, type ShotRef, type SurfaceState } from './state.js'
import { startSync, toSnapshot } from './sync.js'

const RUN = '20261230-011207-qafu'
const clean = { axe: [], overflowX: false, smallTargets: 0, consoleErrors: [], cls: 0 }
const shot = (png: string, probes: ShotRef['probes'] = clean, penalty = 0): ShotRef => ({ png, probes, penalty })

function screen(key: string, over: Partial<SurfaceState> = {}): SurfaceState {
  return {
    surface: { key, kind: 'page', path: `/${key}`, steps: [], label: key, domHash: 'h' },
    status: 'accepted',
    note: null,
    baseline: { desktop: shot(`shots/${key}/baseline-desktop.png`) },
    iterations: [
      {
        n: 1, agent: 'claude-code', model: null, startedAt: '', durationMs: 1000, outcome: 'accepted', reason: 'Kept', commitSha: 'bbc51b74',
        pixelDiff: { desktop: 0.01 }, logTail: '', after: { desktop: shot(`shots/${key}/iter1-desktop.png`) }, diffPng: { desktop: `shots/${key}/iter1-desktop-diff.png` },
      },
    ],
    ...over,
  }
}

function runState(over: Partial<RunState> = {}): RunState {
  return {
    version: 1, runId: RUN, baseUrl: 'http://localhost:5173', createdAt: '2026-12-30T01:12:07.000Z', updatedAt: '', agent: 'claude-code', model: null,
    worktree: '/w', branch: `mushi-ux/${RUN}`, baseSha: '57cd809c', phase: 'done', finishedAt: '2026-12-30T01:20:00.000Z',
    surfaces: [screen('home'), screen('about')],
    ...over,
  }
}

interface Snapshot { status: string; finished_at: string | null; surfaces: Array<{ surface_key: string; shots: Record<string, string>; iterations: Array<{ shots: Record<string, string> }> }> }

let dir: string
let server: Server
let endpoint: string
let snapshots: Snapshot[]
let pictures: string[]
/** What the console answers for a request instead of success: a status and an error code. */
let answer: (method: string, url: string) => { status: number; code: string } | null
let rowId: string

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-ux-sync-run-'))
  snapshots = []
  pictures = []
  answer = () => null
  rowId = 'row-1'
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = req.url ?? ''
      res.setHeader('content-type', 'application/json')
      const no = answer(req.method ?? '', url)
      if (no) {
        res.statusCode = no.status
        return res.end(JSON.stringify({ ok: false, error: { code: no.code, message: no.code } }))
      }
      if (url.startsWith('/upload/')) {
        pictures.push(url.slice('/upload/'.length))
        return res.end('{}')
      }
      if (url.endsWith('/uploads')) {
        const names = JSON.parse(body).names as string[]
        return res.end(JSON.stringify({ ok: true, data: { uploads: names.map((name) => ({ name, signedUrl: `${endpoint}/upload/${name}` })) } }))
      }
      snapshots.push(JSON.parse(body) as Snapshot)
      res.end(JSON.stringify({ ok: true, data: { id: rowId } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

function writeRun(state: RunState, without: string[] = []) {
  const png = PNG.sync.write(new PNG({ width: 4, height: 4 }))
  for (const s of state.surfaces) {
    for (const rel of [...Object.values(s.baseline).map((b) => b.png), ...s.iterations.flatMap((i) => [...Object.values(i.after).map((a) => a.png), ...Object.values(i.diffPng)])]) {
      if (without.includes(rel)) continue
      mkdirSync(dirname(join(dir, rel)), { recursive: true })
      writeFileSync(join(dir, rel), png)
    }
  }
  saveState(dir, state)
}
const sync = (events = new EventEmitter(), log: (m: string) => void = () => {}) =>
  startSync(dir, { apiKey: 'k', projectId: 'p1', endpoint, mode: 'local' }, events, log, { retryDelaysMs: [1, 1] })
const last = () => snapshots.at(-1)!

describe('a synced run at its end', () => {
  it('says the run is done although a picture did not upload, and names what is missing', async () => {
    writeRun(runState())
    answer = (_m, url) => (url === '/upload/home/before-desktop.png' ? { status: 500, code: 'STORAGE' } : null)
    expect(await sync().finish()).toMatch(/1 picture/)
    expect(last().status).toBe('done')
    // The other pictures arrived, the later screen's too.
    expect(last().surfaces.map((s) => Object.keys(s.shots).sort())).toEqual([['after-desktop', 'diff-desktop'], ['after-desktop', 'before-desktop', 'diff-desktop']])
  })

  it('says the run is done although a picture file is gone from this computer', async () => {
    writeRun(runState(), ['shots/home/baseline-desktop.png'])
    expect(await sync().finish()).toMatch(/1 picture/)
    expect(last().status).toBe('done')
    expect(last().surfaces[1]?.shots['before-desktop']).toBe('about/before-desktop.png')
  })

  it('tries the last sync again after the console was away for a moment', async () => {
    writeRun(runState())
    let away = 1
    answer = (method) => (method === 'PUT' && away-- > 0 ? { status: 503, code: 'BUSY' } : null)
    expect(await sync().finish()).toBeNull()
    expect(last().status).toBe('done')
  })

  it('tells a person with an expired key what to do, and does not keep asking', async () => {
    writeRun(runState())
    let asked = 0
    answer = () => (asked++, { status: 401, code: 'INVALID_API_KEY' })
    expect(await sync().finish()).toMatch(/expired or was revoked.*`mushi login`/)
    expect(asked).toBe(1)
  })

  it('stops asking during a run once the key is refused, and says so once', async () => {
    writeRun(runState({ phase: 'working', finishedAt: null }))
    let asked = 0
    answer = () => (asked++, { status: 401, code: 'INVALID_API_KEY' })
    const events = new EventEmitter()
    const said: string[] = []
    const handle = sync(events, (m) => said.push(m))
    events.emit('event', { type: 'state' })
    await vi.waitFor(() => expect(said).toHaveLength(1), { timeout: 10_000 })
    expect(said[0]).toMatch(/run itself goes on/i)
    events.emit('event', { type: 'state' })
    await handle.finish()
    // The one refusal, and the last try at the end.
    expect(asked).toBe(2)
  })

  it('tells the studio what did not arrive, and that it arrived after all', async () => {
    writeRun(runState({ phase: 'working', finishedAt: null }))
    let away = true
    answer = () => (away ? { status: 503, code: 'BUSY' } : null)
    const events = new EventEmitter()
    const told: Array<string | null> = []
    events.on('event', (e) => e.type === 'sync' && told.push(e.problem))
    const handle = sync(events)
    events.emit('event', { type: 'state' })
    await vi.waitFor(() => expect(told).toEqual(['BUSY']), { timeout: 10_000 })
    away = false
    expect(await handle.finish()).toBeNull()
    expect(told).toEqual(['BUSY', null])
  })

  it('calls a run that was killed midway stopped, not done', async () => {
    writeRun(runState({ phase: 'working', finishedAt: null, pr: { url: 'https://github.com/a/b/pull/1', number: 1, added: false } }))
    expect(await sync().finish()).toBeNull()
    expect(last().status).toBe('stopped')
    expect(last().finished_at).toBeTruthy()
  })
})

describe('a second process that syncs the same run (Resume, Open draft PR)', () => {
  it('never takes the pictures away and does not upload them again', async () => {
    writeRun(runState())
    expect(await sync().finish()).toBeNull()
    const uploads = pictures.length
    snapshots = []
    expect(await sync().finish()).toBeNull()
    expect(pictures).toHaveLength(uploads)
    for (const s of snapshots) expect(s.surfaces[0]?.shots['before-desktop']).toBe('home/before-desktop.png')
    // Nothing new to upload: one request, not two that each rewrite every screen.
    expect(snapshots).toHaveLength(1)
  })

  it('uploads them again when the console no longer has that run', async () => {
    writeRun(runState())
    await sync().finish()
    const uploads = pictures.length
    rowId = 'row-2'
    await sync().finish()
    expect(pictures).toHaveLength(uploads * 2)
  })

  it('uploads each picture once: the kept version is the attempt that was kept', async () => {
    writeRun(runState())
    await sync().finish()
    expect([...pictures].sort()).toEqual(['about/before-desktop.png', 'about/iter1-after-desktop.png', 'about/iter1-diff-desktop.png', 'home/before-desktop.png', 'home/iter1-after-desktop.png', 'home/iter1-diff-desktop.png'])
    expect(last().surfaces[0]?.shots).toEqual({ 'before-desktop': 'home/before-desktop.png', 'after-desktop': 'home/iter1-after-desktop.png', 'diff-desktop': 'home/iter1-diff-desktop.png' })
  })
})

describe('what the console is told about a screen', () => {
  it('lists a problem that only the phone has, since the score counts it', () => {
    const s = screen('home', {
      status: 'reverted', iterations: [],
      baseline: {
        desktop: shot('d.png', { ...clean, axe: [{ id: 'label', impact: 'serious', help: 'Label', count: 1, targets: [] }] }, 5),
        mobile: shot('m.png', { ...clean, overflowX: true, smallTargets: 4, axe: [{ id: 'label', impact: 'serious', help: 'Label', count: 3, targets: [] }], layout: [{} as never, {} as never] }, 25),
      },
    })
    const row = toSnapshot(runState({ surfaces: [s] }), true, new Map()).surfaces[0]!
    expect(row.penalty_before).toBe(25)
    expect(row.probe_before).toEqual({ axe: [{ id: 'label', impact: 'serious', help: 'Label', count: 3 }], overflowX: true, smallTargets: 4, consoleErrors: 0, cls: 0, layout: 2 })
  })

  it('sends text the database can store: no half emoji, no NUL', async () => {
    const s = screen('home', { note: `${'a'.repeat(999)}\u{1F600}`, iterations: [] })
    s.surface.label = 'Home\u0000 page'
    writeRun(runState({ surfaces: [s] }))
    expect(await sync().finish()).toBeNull()
    const sent = JSON.stringify(last())
    expect(sent).not.toMatch(/\\ud83d|\\u0000/)
    expect(sent).toContain('Home page')
  })
})
