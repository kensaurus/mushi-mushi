/**
 * FILE: native-config-run.test.ts
 * PURPOSE: The native config check end to end (ADR 0086) against the fake
 *          database and a fake npm registry serving a tarball built in memory:
 *          - glot.it's GoogleAuth case becomes one `native_config` report
 *            (status classified, confidence 1, pattern_key per plugin + key),
 *            filed by vuln-watch's daily pass;
 *          - the plugin's facts are cached by name@version: a second run reads
 *            no tarball and files nothing new;
 *          - adding androidClientId closes the report as fixed with the sha; a
 *            regression reopens it; a dismissed one is never filed again;
 *          - an unreadable config leaves an open report alone.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { fakePackageTarball, sri } from './__stubs__/npm-tarball.ts'
import type { PackageFile } from '../../supabase/functions/_shared/native-config/plugin-facts.ts'
import { bugStateReportInput, deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { reportSourceKindOf } from '../../supabase/functions/_shared/report-source-kind.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let nc: typeof import('../../supabase/functions/_shared/native-config-db.ts')
let watch: typeof import('../../supabase/functions/_shared/vuln-watch-db.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  nc = await import('../../supabase/functions/_shared/native-config-db.ts')
  watch = await import('../../supabase/functions/_shared/vuln-watch-db.ts')
})

const P = '1000000b-0000-4000-8000-000000000000'
const R = '2000000b-0000-4000-8000-000000000000'
const SHA = 'c'.repeat(40)
const NOW = new Date('2026-12-02T12:00:00Z')
const PKG = '@example/capacitor-google-auth'
const VER = '3.4.0-rc.4'

const CONFIG = `import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.example.app",
  plugins: {
    GoogleAuth: {
      scopes: ["profile", "email"],
      serverClientId: "000000000000-fakefakefakefakefakefakefakefake.apps.googleusercontent.com",
      forceCodeForRefreshToken: true,
    },
  },
};
export default config;
`

const PLUGIN: PackageFile[] = [
  {
    path: 'android/src/main/java/com/example/googleauth/GoogleAuth.java',
    text: '@CapacitorPlugin()\npublic class GoogleAuth extends Plugin {\n  public void initialize(PluginCall call) {\n    String id = getConfig().getString("androidClientId", getConfig().getString("clientId", "placeholder"));\n    boolean f = getConfig().getBoolean("forceCodeForRefreshToken", false);\n    String s = getConfig().getString("scopes", "");\n    String c = call.getData().getString("clientId", id);\n  }\n}\n',
  },
  {
    path: 'ios/Plugin/Plugin.swift',
    text: 'public class GoogleAuth: CAPPlugin {\n  func a() { let x = getConfig().getString("iosClientId"); let y = getConfig().getString("clientId"); let z = getConfig().getString("serverClientId"); let f = getConfig().getBoolean("forceCodeForRefreshToken", false); let s = getConfigValue("scopes") }\n}\n',
  },
  { path: 'ios/Plugin/Plugin.m', text: 'CAP_PLUGIN(GoogleAuth, "GoogleAuth",\n  CAP_PLUGIN_METHOD(signIn, CAPPluginReturnPromise);\n)\n' },
]

function lockfile(): string {
  return JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', dependencies: { [PKG]: `^${VER}`, react: '^19.0.0' } },
      [`node_modules/${PKG}`]: { version: VER },
      'node_modules/react': { version: '19.0.0' },
    },
  })
}

function repo(config = CONFIG): Record<string, string> {
  return {
    'package.json': JSON.stringify({ name: 'app', dependencies: { [PKG]: `^${VER}`, react: '^19.0.0' } }),
    'package-lock.json': lockfile(),
    'capacitor.config.ts': config,
    'android/app/build.gradle': 'apply plugin: "com.android.application"\n',
    'ios/App/App.xcodeproj/project.pbxproj': '// pbxproj\n',
  }
}

async function registry() {
  const gz = await fakePackageTarball(PLUGIN)
  const integrity = await sri(gz)
  const calls: string[] = []
  const fetcher = async (url: string) => {
    calls.push(url)
    if (url === `https://registry.npmjs.org/@example%2fcapacitor-google-auth/${VER}`) {
      return Response.json({ dist: { tarball: `https://registry.npmjs.org/${PKG}/-/capacitor-google-auth-${VER}.tgz`, integrity } })
    }
    if (url.endsWith('.tgz')) return new Response(gz)
    // OSV / KEV / EPSS: nothing known.
    if (url.includes('api.osv.dev')) return Response.json({ results: [] })
    return new Response('not found', { status: 404 })
  }
  return { fetcher, calls }
}

function seed(extra: Record<string, unknown[]> = {}): FakeDb {
  return makeFakeDb(
    {
      projects: [{ id: P, name: 'app', owner_id: 'user-a', organization_id: 'org-a' }],
      project_repos: [{ id: R, project_id: P, is_primary: true, repo_url: 'https://github.com/o/r' }],
      project_settings: [{ project_id: P }],
      reports: [], native_plugin_facts: [], dependency_vulns: [], vuln_advisories: [], vuln_cve_signals: [], vuln_feed_state: [], runtime_advisories: [], gate_runs: [], gate_findings: [], vuln_watch_leases: [], project_codebase_files: [],
      ...extra,
    } as never,
    {
      autoId: true,
      partialUniques: {
        reports: {
          keys: ['project_id', 'pattern_key'],
          where: (r) => r.source === 'native_config' && r.pattern_key != null && r.parent_report_id == null && ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'].includes(String(r.status)),
        },
      },
    },
  )
}

function ctx(files: Record<string, string>, installed = [{ ecosystem: 'npm', name: PKG, version: VER, sourcePath: 'package-lock.json' }]) {
  return {
    projectId: P,
    repo: { ref: { owner: 'o', repo: 'r' }, token: 't', repoUrl: 'https://github.com/o/r', defaultBranchHint: 'main' } as never,
    repoUrl: 'https://github.com/o/r',
    sha: SHA,
    entries: Object.keys(files).map((path) => ({ path, size: files[path].length, sha: 'b'.repeat(40) })),
    treeComplete: true,
    installed,
  }
}

function deps(files: Record<string, string>, fetcher: (url: string) => Promise<Response>) {
  return {
    readBlobs: async (_r: unknown, _s: string, paths: readonly string[]) => new Map(paths.map((p) => [p, files[p] ?? null])),
    fetcher,
    now: () => NOW,
  }
}

describe('runNativeConfigCheck', () => {
  it('files glot.it\'s GoogleAuth case as one classified native_config report', async () => {
    const db = seed()
    const { fetcher, calls } = await registry()
    const files = repo()
    const out = await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    expect(out).toMatchObject({ configs: ['capacitor.config.ts'], packagesRead: 1, findings: 1, filed: 1, closed: 0 })
    const reports = db.table('reports')
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      project_id: P,
      source: 'native_config',
      status: 'classified',
      confidence: 1,
      severity: 'high',
      pattern_key: 'native_config:GoogleAuth:serverClientId',
      summary: 'Android GoogleAuth ignores serverClientId in capacitor.config.ts: the plugin reads androidClientId or clientId, not serverClientId',
    })
    expect(String(reports[0].description)).toContain('android/src/main/java/com/example/googleauth/GoogleAuth.java:4')
    // Only the package name and version went out.
    expect(calls).toEqual([`https://registry.npmjs.org/@example%2fcapacitor-google-auth/${VER}`, `https://registry.npmjs.org/${PKG}/-/capacitor-google-auth-${VER}.tgz`])
    expect(db.table('native_plugin_facts')).toEqual([expect.objectContaining({ package_name: PKG, version: VER, error: null })])

    // Second run: facts from the cache, nothing new filed.
    calls.length = 0
    const again = await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    expect(again).toMatchObject({ packagesRead: 0, findings: 1, filed: 0 })
    expect(calls).toEqual([])
    expect(db.table('reports')).toHaveLength(1)

    // The console: Bugs shows it as a Mushi Mushi check, already diagnosed, with
    // one main action (the fix prompt), and Stage 2 has nothing to add.
    expect(reportSourceKindOf({ source: reports[0].source as string })).toBe('check')
    expect(deriveBugState({ report: bugStateReportInput(reports[0]), truth: null })).toMatchObject({
      state: 'diagnosed',
      fix_offered: true,
      action: { kind: 'fix', label: 'Copy the fix prompt' },
    })

    const open = await nc.openNativeConfigFindings(db as never, P)
    expect(open).toEqual([{ reportId: reports[0].id, platforms: ['android'], pluginId: 'GoogleAuth', key: 'serverClientId', title: reports[0].summary }])
  })

  it('closes the report once the config sets androidClientId, and reopens it on a regression', async () => {
    const db = seed()
    const { fetcher } = await registry()
    const files = repo()
    await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    const fixed = repo(CONFIG.replace('forceCodeForRefreshToken: true,', 'androidClientId: "000000000000-fakefakefakefakefakefakefakefake.apps.googleusercontent.com",\n      forceCodeForRefreshToken: true,'))
    // The fix the report names: androidClientId added, serverClientId kept for iOS.
    const out = await nc.runNativeConfigCheck(db as never, ctx(fixed), deps(fixed, fetcher))
    expect(out).toMatchObject({ findings: 0, closed: 1 })
    const [r] = db.table('reports')
    expect(r).toMatchObject({ status: 'fixed' })
    expect((r.custom_metadata as { resolution: { kind: string; sha: string } }).resolution).toMatchObject({ kind: 'native_config_recheck', sha: SHA })

    const back = await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    expect(back).toMatchObject({ reopened: 1, filed: 0 })
    expect(db.table('reports')).toEqual([expect.objectContaining({ status: 'reopened' })])
  })

  it('does not close an open report when the registry is down and nothing is cached', async () => {
    const db = seed()
    const { fetcher } = await registry()
    const files = repo()
    await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    db.table('native_plugin_facts').splice(0)
    const down = async (url: string) => (url.includes('registry.npmjs.org') ? new Response('bad gateway', { status: 502 }) : fetcher(url))
    const out = await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, down))
    expect(out).toMatchObject({ findings: 0, closed: 0 })
    expect(db.table('reports')).toEqual([expect.objectContaining({ status: 'classified' })])
  })

  it('never files again what a person dismissed', async () => {
    const db = seed({ reports: [{ id: 'r-dismissed', project_id: P, source: 'native_config', status: 'dismissed', closed_reason: 'false_alarm', pattern_key: 'native_config:GoogleAuth:serverClientId', parent_report_id: null, environment: {}, created_at: '2026-12-01T00:00:00Z' }] })
    const { fetcher } = await registry()
    const files = repo()
    const out = await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    expect(out).toMatchObject({ findings: 1, filed: 0 })
    expect(db.table('reports')).toHaveLength(1)
  })

  it('leaves an open report alone when the config could not be read', async () => {
    const db = seed()
    const { fetcher } = await registry()
    const files = repo()
    await nc.runNativeConfigCheck(db as never, ctx(files), deps(files, fetcher))
    const unreadable = { ...deps(files, fetcher), readBlobs: async (_r: unknown, _s: string, paths: readonly string[]) => new Map(paths.map((p) => [p, null])) }
    const out = await nc.runNativeConfigCheck(db as never, ctx(files), unreadable)
    expect(out.closed).toBe(0)
    expect(db.table('reports')).toEqual([expect.objectContaining({ status: 'classified' })])
  })
})

describe('vuln-watch runs the native config check', () => {
  it('files the native_config report from the daily pass and records it on the run', async () => {
    const db = seed()
    const { fetcher } = await registry()
    const files = repo()
    const out = await watch.runVulnWatch(db as never, P, {
      resolveRepo: async () => ({ ok: true as const, repo: { ref: { owner: 'o', repo: 'r' }, token: 't', repoUrl: 'https://github.com/o/r', defaultBranchHint: 'main' } }),
      getDefaultHead: async () => ({ branch: 'main', sha: SHA }),
      listTree: async () => ({ entries: Object.keys(files).map((path) => ({ path, size: files[path].length, sha: 'b'.repeat(40) })), truncated: false }),
      readBlobs: async (_r: unknown, _s: string, paths: readonly string[]) => new Map(paths.map((p) => [p, files[p] ?? null])),
      readBlobText: async () => null,
      fetcher,
      now: () => NOW,
    } as never, 'cron')
    expect(out.commitSha).toBe(SHA)
    expect(db.table('reports').filter((r) => r.source === 'native_config')).toHaveLength(1)
    const run = db.table('gate_runs').at(-1)!
    expect((run.summary as { native_config: { filed: number } }).native_config).toMatchObject({ filed: 1, findings: 1 })
  })

  it('can be turned off', async () => {
    const db = seed()
    const { fetcher, calls } = await registry()
    const files = repo()
    await watch.runVulnWatch(db as never, P, {
      resolveRepo: async () => ({ ok: true as const, repo: { ref: { owner: 'o', repo: 'r' }, token: 't', repoUrl: 'https://github.com/o/r', defaultBranchHint: 'main' } }),
      getDefaultHead: async () => ({ branch: 'main', sha: SHA }),
      listTree: async () => ({ entries: Object.keys(files).map((path) => ({ path, size: files[path].length, sha: 'b'.repeat(40) })), truncated: false }),
      readBlobs: async (_r: unknown, _s: string, paths: readonly string[]) => new Map(paths.map((p) => [p, files[p] ?? null])),
      readBlobText: async () => null,
      fetcher,
      now: () => NOW,
      nativeConfig: false,
    } as never, 'cron')
    expect(db.table('reports').filter((r) => r.source === 'native_config')).toHaveLength(0)
    expect(calls.some((u) => u.includes('registry.npmjs.org'))).toBe(false)
  })
})
