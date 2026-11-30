import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanBuild, readBuild, webBuild } from './build-info.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const folder = (build?: unknown) => {
  const d = mkdtempSync(join(tmpdir(), 'mushi-build-'))
  dirs.push(d)
  if (build !== undefined) writeFileSync(join(d, 'build.json'), JSON.stringify(build))
  return d
}

describe('which build a capture folder shows', () => {
  it('reads build.json the templates write, and the flags win over it', () => {
    const d = folder({ appVersion: '1.117.0', buildNumber: 1117, otaId: 'ota.429', osVersion: 'Android 15', deviceModel: 'sdk_gphone64_x86_64' })
    expect(readBuild(d, { buildNumber: '1118' })).toEqual({ appVersion: '1.117.0', buildNumber: '1118', otaId: 'ota.429', osVersion: 'Android 15', deviceModel: 'sdk_gphone64_x86_64' })
  })

  it("falls back to the CI's commit, and says nothing when nothing is known", () => {
    expect(readBuild(folder(), {}, 'ABCDEF1234')).toEqual({ commitSha: 'abcdef1234' })
    expect(readBuild(folder({ commitSha: '1234567' }), {}, 'abcdef1234').commitSha).toBe('1234567')
    expect(readBuild(folder())).toEqual({})
  })

  it('leaves out values the server would refuse instead of failing the upload', () => {
    expect(cleanBuild({ commitSha: 'main', envUrl: 'file:///x', appVersion: 'x'.repeat(41), capturedAt: 'yesterday', osVersion: 'iOS 18.2' })).toEqual({ osVersion: 'iOS 18.2' })
  })

  it('reads the version a web app publishes, never guessing one', () => {
    expect(webBuild({ meta: '2.4.1', url: 'https://app.example.com/' })).toEqual({ appVersion: '2.4.1', envUrl: 'https://app.example.com/' })
    expect(webBuild({ json: { version: '2.4.1', build: 88, commit: 'abcdef12' }, url: 'https://app.example.com' })).toMatchObject({ appVersion: '2.4.1', buildNumber: '88', commitSha: 'abcdef12' })
    expect(webBuild({ json: '<html>', url: 'https://app.example.com' })).toEqual({ envUrl: 'https://app.example.com' })
  })
})
