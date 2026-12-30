import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pageKeyOf, pngDimensions, readCaptureBuild, readCapturePages, scoreSummary } from '../ux-captures.js'

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(32)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function folder(screens: Record<string, Record<string, Buffer | string>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mushi-mcp-captures-'))
  dirs.push(dir)
  for (const [name, files] of Object.entries(screens)) {
    mkdirSync(join(dir, 'pages', name), { recursive: true })
    for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, 'pages', name, f), body)
  }
  return dir
}

describe('upload_ux_captures on stdio: reading a captures folder', () => {
  it('reads each screen with its shots and fills what was not measured', () => {
    const dir = folder({
      'sign up': { 'settled.png': png(390, 844) },
      home: { 'early.png': png(390, 844), 'settled.png': png(390, 844), 'facts.json': JSON.stringify({ label: 'Home', text: 'Welcome back' }) },
    })
    const pages = readCapturePages(dir)
    expect(pages.map((p) => p.facts.key)).toEqual(['/home', '/sign-up'])
    expect(pages[0]).toMatchObject({ shots: ['early', 'settled'], facts: { label: 'Home', text: 'Welcome back', axe: null, settleMs: null, viewport: { width: 390, height: 844 } } })
  })

  it('keys screens as the server stores them: by path, by name when they share one (live 2026-11-30)', () => {
    const dir = folder({
      '01-home': { 'settled.png': png(390, 844), 'facts.json': JSON.stringify({ key: '01-home', path: '/' }) },
      '02-learn': { 'settled.png': png(390, 844), 'facts.json': JSON.stringify({ key: '02-learn', path: '/' }) },
      about: { 'settled.png': png(390, 844), 'facts.json': JSON.stringify({ key: 'x', path: '/about/' }) },
    })
    expect(readCapturePages(dir).map((p) => p.facts.key)).toEqual(['/01-home', '/02-learn', '/about'])
    expect(pageKeyOf('/team?utm=1&view=sso#x')).toBe('/team?view=sso')
  })

  it("reads the build a capture wrote in build.json, leaving out what the server would refuse", () => {
    const dir = folder({ home: { 'settled.png': png(390, 844) } })
    writeFileSync(join(dir, 'build.json'), JSON.stringify({ appVersion: '1.117.0', buildNumber: 1117, commitSha: 'main', otaId: 'ota.429' }))
    expect(readCaptureBuild(dir)).toEqual({ appVersion: '1.117.0', buildNumber: '1117', otaId: 'ota.429' })
    expect(readCaptureBuild(folder({}))).toEqual({})
  })

  it('hashes each settled picture for shot_hash, and sums a run up by its typical score, not the mean', () => {
    const pages = readCapturePages(folder({ a: { 'settled.png': png(390, 844) }, b: { 'settled.png': png(390, 844) } }))
    expect(pages[0]!.shotHash).toMatch(/^[0-9a-f]{16}$/)
    expect(pages[0]!.shotHash).toBe(pages[1]!.shotHash)
    expect(scoreSummary([2, 8, 8, 7, 5])).toEqual({ typical: 7, bands: { needsWork: 1, ok: 1, good: 3 } })
    expect(scoreSummary([])).toEqual({ typical: null, bands: { needsWork: 0, ok: 0, good: 0 } })
  })

  it('refuses what cannot be uploaded', () => {
    expect(() => readCapturePages(folder({}))).toThrow(/pages/)
    expect(() => readCapturePages(folder({ a: { 'settled.png': 'text' } }))).toThrow(/not a PNG/)
    expect(pngDimensions(new Uint8Array(4))).toBeNull()
  })
})

describe('upload_ux_captures on stdio: a link that leads out of the folder (issue 1660)', () => {
  const secret = () => {
    const out = mkdtempSync(join(tmpdir(), 'mushi-mcp-outside-'))
    dirs.push(out)
    writeFileSync(join(out, 'settled.png'), png(390, 844))
    writeFileSync(join(out, 'facts.json'), JSON.stringify({ token: 'not yours' }))
    return out
  }

  it('refuses a screen folder that is a link to another place', () => {
    const dir = folder({ home: { 'settled.png': png(390, 844) } })
    symlinkSync(secret(), join(dir, 'pages', 'other'), 'junction')
    expect(() => readCapturePages(dir)).toThrow(/other is a link to a place outside/)
  })

  it.skipIf(process.platform === 'win32')('refuses a facts.json that is a link to another file', () => {
    const dir = folder({ home: { 'settled.png': png(390, 844) } })
    symlinkSync(join(secret(), 'facts.json'), join(dir, 'pages', 'home', 'facts.json'))
    expect(() => readCapturePages(dir)).toThrow(/facts\.json is a link to a place outside/)
  })

  it('takes a link that stays inside, and a captures folder that is a link itself', () => {
    const dir = folder({ home: { 'settled.png': png(390, 844) } })
    symlinkSync(join(dir, 'pages', 'home'), join(dir, 'pages', 'start'), 'junction')
    const alias = join(secret(), 'alias')
    symlinkSync(dir, alias, 'junction')
    expect(readCapturePages(alias).map((p) => p.facts.key)).toEqual(['/home', '/start'])
  })
})
