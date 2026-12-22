/**
 * FILE: packages/server/supabase/functions/_shared/native-config/check.ts
 * PURPOSE: The decision (ADR 0086): which keys in an app's Capacitor config
 *          the installed native plugin never reads, and the report that says
 *          so with the evidence and the fix. Pure.
 *
 * A key is flagged only when every fact needed is in hand. Each rule below is
 * one way of being unsure, and each one turns into "unknown", never a finding:
 *
 *   - the plugin block, or the plugin's value, is not an object literal;
 *   - no analysed package registers the plugin id on that platform, or two do;
 *   - the app does not ship that platform (no android/ or ios/ project);
 *   - the platform has a computed read (dynamic) anywhere in the package, or
 *     any analysed package looks up another plugin's block by a computed name;
 *   - the key is a string literal anywhere in that platform's sources (read
 *     through an API Mushi does not recognise).
 *
 * Two kinds of finding, because a key read on one platform only is often by
 * design (`PushNotifications.presentationOptions` is iOS-only):
 *
 *   unread_everywhere   no platform reads the key, and the package's own JS
 *                       never names it. The setting does nothing at all.
 *   unread_on_platform  the platform reads other keys with the same role (same
 *                       trailing words, e.g. androidClientId / clientId for
 *                       serverClientId), the key does not name another
 *                       platform (iosX, androidX), and the plugin's own docs
 *                       for it do not name only another platform. This is
 *                       glot.it's GoogleAuth case (2026-12-02).
 */

import { PLATFORMS, type ConfigRead, type Platform, type PluginFacts } from './plugin-facts.ts'
import type { ParsedCapacitorConfig } from './config-parse.ts'

export const PLATFORM_LABEL: Record<Platform, string> = { android: 'Android', ios: 'iOS' }

export interface NativeConfigFinding {
  pluginId: string
  key: string
  kind: 'unread_everywhere' | 'unread_on_platform'
  /** Platforms the app ships where the key is ignored. */
  platforms: Platform[]
  configPath: string
  configLine: number
  conditional: boolean
  packageName: string
  version: string
  /** What the plugin does read on each flagged platform, in source order. */
  readsOn: Partial<Record<Platform, ConfigRead[]>>
  /** Where another platform reads the key. */
  readElsewhere: Array<ConfigRead & { platform: Platform }>
  /** Keys with the same role the flagged platform reads (`androidClientId`, `clientId`). */
  sameRole: string[]
}

export interface NativeConfigUnknown {
  pluginId: string
  platform: Platform | null
  why: string
}

export interface NativeConfigOutcome {
  findings: NativeConfigFinding[]
  unknown: NativeConfigUnknown[]
  /** Plugin keys checked and found read (or not decidable): for the run summary. */
  checked: number
}

/** camelCase / snake_case words, lower-cased. */
export function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
}

/** The trailing words after the first, when there are at least two of them (`serverClientId` → `clientid`). */
export function roleOf(key: string): string | null {
  const w = keyWords(key)
  if (w.length < 3) return null
  return w.slice(1).join('')
}

const OTHER_PLATFORM_WORD: Record<Platform, RegExp> = {
  android: /^(ios|iphone|ipad|apple|swift)$/,
  ios: /^(android|google|gms|kotlin)$/,
}

function namesOtherPlatform(key: string, platform: Platform): boolean {
  return keyWords(key).some((w) => OTHER_PLATFORM_WORD[platform].test(w))
}

/** The plugin's docs for the key name only another platform ("Only available on iOS", "@platform ios"). */
export function docsSayOtherPlatformOnly(doc: string | undefined, platform: Platform): boolean {
  if (!doc) return false
  const mentionsIos = /\bi(?:OS|os)\b|\biPadOS\b|\bApple\b/.test(doc)
  const mentionsAndroid = /\bAndroid\b/i.test(doc)
  return platform === 'android' ? mentionsIos && !mentionsAndroid : mentionsAndroid && !mentionsIos
}

export interface CheckInput {
  configPath: string
  config: ParsedCapacitorConfig
  /** Platforms the app has a native project for. */
  shipped: Platform[]
  /** Facts of every analysed package: plugins, plus @capacitor/android and @capacitor/ios. */
  packages: PluginFacts[]
}

export function checkNativeConfig(input: CheckInput): NativeConfigOutcome {
  const findings: NativeConfigFinding[] = []
  const unknown: NativeConfigUnknown[] = []
  let checked = 0
  if (input.config.pluginsOpaque) {
    unknown.push({ pluginId: '*', platform: null, why: input.config.reason ?? 'The plugins block could not be read.' })
    return { findings, unknown, checked }
  }
  // Reads of each plugin id per platform, from every package (cross-plugin reads included).
  const readsOf = (id: string, p: Platform): ConfigRead[] => input.packages.flatMap((pkg) => (pkg.platforms[p]?.reads ?? []).filter((r) => r.plugin === id))
  const platformBlind = new Set<Platform>(PLATFORMS.filter((p) => input.packages.some((pkg) => pkg.platforms[p]?.crossDynamic)))
  for (const p of platformBlind) unknown.push({ pluginId: '*', platform: p, why: 'A package looks up plugin settings by a computed name.' })

  for (const plugin of input.config.plugins) {
    if (plugin.opaque) {
      unknown.push({ pluginId: plugin.id, platform: null, why: 'Its settings are built elsewhere, not written in the config.' })
      continue
    }
    // The package that registers the id, per platform (core registers SystemBars on each side).
    const owner = new Map<Platform, PluginFacts>()
    const decidable = new Map<Platform, boolean>()
    for (const p of PLATFORMS) {
      const regs = input.packages.filter((pkg) => pkg.platforms[p]?.ids.includes(plugin.id))
      if (regs.length > 1) unknown.push({ pluginId: plugin.id, platform: p, why: `${regs.length} packages register this id (${regs.map((r) => r.name).join(', ')}).` })
      if (regs.length !== 1) {
        decidable.set(p, false)
        continue
      }
      const pkg = regs[0]
      owner.set(p, pkg)
      // Decidable when nothing on the platform is computed.
      const facts = pkg.platforms[p]!
      let ok = true
      if (facts.dynamic.length) {
        unknown.push({ pluginId: plugin.id, platform: p, why: `${pkg.name} reads settings by a computed key (${facts.dynamic[0].file}:${facts.dynamic[0].line}, ${facts.dynamic[0].why}).` })
        ok = false
      }
      if (platformBlind.has(p)) ok = false
      decidable.set(p, ok)
    }
    if (owner.size === 0) {
      unknown.push({ pluginId: plugin.id, platform: null, why: 'No installed package registers this plugin id.' })
      continue
    }
    const owners = [...new Set(owner.values())]
    const docs = (key: string) => owners.map((o) => o.docs[key]).filter(Boolean).join(' | ') || undefined
    for (const k of plugin.keys) {
      checked++
      const readOn = new Map<Platform, ConfigRead[]>(PLATFORMS.map((p) => [p, readsOf(plugin.id, p)]))
      const readsKey = (p: Platform) => readOn.get(p)!.some((r) => r.key === k.key)
      const literalOn = (p: Platform) => input.packages.some((x) => x.platforms[p]?.literals.includes(k.key))
      const withSources = [...owner.keys()]
      const readElsewhere = PLATFORMS.flatMap((p) => readOn.get(p)!.filter((r) => r.key === k.key).map((r) => ({ ...r, platform: p })))

      // 1. Read nowhere: every platform with sources is decidable, none reads or names it.
      if (
        withSources.every((p) => decidable.get(p) && !readsKey(p) && !literalOn(p)) &&
        !owners.some((o) => o.jsWords.includes(k.key))
      ) {
        const pkg = owner.get(withSources.find((p) => input.shipped.includes(p)) ?? withSources[0])!
        const platforms = input.shipped.filter((p) => withSources.includes(p))
        if (platforms.length) {
          findings.push(baseFinding(input, plugin.id, k, pkg, 'unread_everywhere', platforms, readOn, [], []))
        }
        continue
      }

      // 2. Ignored on one platform that reads a same-role key.
      const role = roleOf(k.key)
      if (!role) continue
      const flagged: Platform[] = []
      let sameRole: string[] = []
      for (const p of PLATFORMS) {
        if (!input.shipped.includes(p) || !decidable.get(p) || readsKey(p) || literalOn(p)) continue
        if (namesOtherPlatform(k.key, p) || docsSayOtherPlatformOnly(docs(k.key), p)) continue
        const siblings = [...new Set(readOn.get(p)!.map((r) => r.key).filter((r) => r !== k.key && r.toLowerCase().endsWith(role)))]
        if (siblings.length === 0) continue
        // The config already sets a key this platform reads for the same role: the value gets there.
        if (siblings.some((s) => plugin.keys.some((x) => x.key === s))) continue
        // Only when some other platform does read the key: else rule 1 decides.
        if (readElsewhere.length === 0) continue
        flagged.push(p)
        sameRole = [...new Set([...sameRole, ...siblings])]
      }
      if (flagged.length) findings.push(baseFinding(input, plugin.id, k, owner.get(flagged[0])!, 'unread_on_platform', flagged, readOn, readElsewhere, sameRole))
    }
  }
  return { findings, unknown, checked }
}

function baseFinding(
  input: CheckInput,
  pluginId: string,
  k: { key: string; line: number; conditional: boolean },
  pkg: PluginFacts,
  kind: NativeConfigFinding['kind'],
  platforms: Platform[],
  readOn: Map<Platform, ConfigRead[]>,
  readElsewhere: NativeConfigFinding['readElsewhere'],
  sameRole: string[],
): NativeConfigFinding {
  const readsOn: NativeConfigFinding['readsOn'] = {}
  for (const p of platforms) {
    const seen = new Set<string>()
    readsOn[p] = [...readOn.get(p)!].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line).filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)))
  }
  return {
    pluginId,
    key: k.key,
    kind,
    platforms,
    configPath: input.configPath,
    configLine: k.line,
    conditional: k.conditional,
    packageName: pkg.name,
    version: pkg.version,
    readsOn,
    readElsewhere: readElsewhere.filter((r) => !platforms.includes(r.platform)),
    sameRole,
  }
}

// ── which packages to read ───────────────────────────────────────────────────

/** Packages read per app per run; facts are cached, so later runs fetch only new versions. */
export const MAX_CANDIDATES = 40
const NOT_A_PLUGIN = new Set(['@capacitor/cli', '@capacitor/core', '@capacitor/assets', '@capacitor/docgen', '@capacitor/create-app', '@capacitor/synapse'])
const CORE = ['@capacitor/android', '@capacitor/ios']

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Installed npm packages that may register a Capacitor plugin: the core
 * platforms first, then names that contain a config plugin id
 * (`GoogleAuth` → capacitor-google-auth), then other `*capacitor*` packages.
 */
export function pluginCandidates(installed: ReadonlyArray<{ name: string; version: string }>, pluginIds: readonly string[]): Array<{ name: string; version: string }> {
  const ids = pluginIds.map(squash).filter((x) => x.length >= 3)
  const seen = new Set<string>()
  const pool = installed.filter((p) => {
    const k = `${p.name}@${p.version}`
    if (seen.has(k)) return false
    seen.add(k)
    return (/capacitor/i.test(p.name) || CORE.includes(p.name)) && !NOT_A_PLUGIN.has(p.name)
  })
  const rank = (p: { name: string }) => (CORE.includes(p.name) ? 0 : ids.some((id) => squash(p.name).includes(id)) ? 1 : 2)
  return pool.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, MAX_CANDIDATES)
}

/**
 * Platforms the app ships: a native project next to the config
 * (`<dir>/android/app/...`, `<dir>/ios/...xcodeproj`), or, when the repo keeps
 * no native project at all (generated in CI by `cap add`), the installed
 * @capacitor/android / @capacitor/ios.
 */
export function shippedPlatforms(configPath: string, treePaths: ReadonlyArray<string>, installedNames: ReadonlyArray<string> = []): Platform[] {
  const dir = configPath.includes('/') ? configPath.slice(0, configPath.lastIndexOf('/') + 1) : ''
  const out: Platform[] = []
  const android = ['android/app/build.gradle', 'android/app/build.gradle.kts', 'android/app/src/main/AndroidManifest.xml'].map((p) => dir + p)
  if (treePaths.some((p) => android.includes(p))) out.push('android')
  if (treePaths.some((p) => p.startsWith(`${dir}ios/`) && /\.xcodeproj\/project\.pbxproj$|\/Podfile$|\/Package\.swift$/.test(p))) out.push('ios')
  const hasNativeDir = treePaths.some((p) => p.startsWith(`${dir}android/`) || p.startsWith(`${dir}ios/`))
  if (out.length === 0 && !hasNativeDir) {
    if (installedNames.includes('@capacitor/android')) out.push('android')
    if (installedNames.includes('@capacitor/ios')) out.push('ios')
  }
  return out
}

// ── the report ───────────────────────────────────────────────────────────────

/** One open report per app, plugin and key. */
export function nativeConfigPatternKey(f: Pick<NativeConfigFinding, 'pluginId' | 'key'>): string {
  return `native_config:${f.pluginId}:${f.key}`.slice(0, 200)
}

export function sourceUrl(pkg: string, version: string, file: string, line?: number): string {
  return `https://unpkg.com/${pkg}@${version}/${file}${line ? `#L${line}` : ''}`
}

export interface NativeConfigReport {
  summary: string
  description: string
  severity: 'high' | 'medium'
  component: string
  tags: string[]
  pattern_key: string
  environment: Record<string, unknown>
}

function fileName(path: string): string {
  return path.split('/').pop() ?? path
}

function orList(words: string[]): string {
  if (words.length <= 1) return words.join('')
  return `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`
}

/** The plain-English report for one finding (no model call). */
export function reportForFinding(f: NativeConfigFinding, repo: { repoUrl: string; commitSha: string }): NativeConfigReport {
  const where = f.platforms.map((p) => PLATFORM_LABEL[p]).join(' and ')
  const cfg = fileName(f.configPath)
  const summary = f.kind === 'unread_on_platform'
    ? `${where} ${f.pluginId} ignores ${f.key} in ${cfg}: the plugin reads ${orList(f.sameRole)}, not ${f.key}`
    : `${f.pluginId} ignores ${f.key} in ${cfg}: ${f.packageName} ${f.version} never reads it`
  const lines: string[] = []
  lines.push(
    `Your ${f.configPath} sets \`plugins.${f.pluginId}.${f.key}\` (line ${f.configLine})${f.conditional ? ' on some builds' : ''}, but ${f.packageName} ${f.version}, the version your lockfile installs, never reads that key on ${where}. The setting does nothing there, and the plugin falls back to its other keys or its defaults.`,
  )
  for (const p of f.platforms) {
    const reads = f.readsOn[p] ?? []
    lines.push('', `What the plugin reads from \`plugins.${f.pluginId}\` on ${PLATFORM_LABEL[p]} (in its source, in order):`)
    if (reads.length === 0) lines.push('- nothing: it reads no setting from the config on this platform.')
    for (const r of reads.slice(0, 12)) lines.push(`- \`${r.key}\` — ${r.file}:${r.line} (${sourceUrl(f.packageName, f.version, r.file, r.line)})`)
    if (reads.length > 12) lines.push(`- and ${reads.length - 12} more.`)
  }
  if (f.readElsewhere.length) {
    const r = f.readElsewhere[0]
    lines.push('', `${PLATFORM_LABEL[r.platform]} does read \`${f.key}\` (${r.file}:${r.line}), so keep it for ${PLATFORM_LABEL[r.platform]}.`)
  }
  lines.push('', 'How to fix:')
  const steps: string[] = []
  if (f.kind === 'unread_on_platform') {
    const target = f.sameRole[0]
    steps.push(`In ${f.configPath}, under \`plugins.${f.pluginId}\`, add \`${target}\` with the value you meant \`${f.key}\` to carry on ${where}${f.readElsewhere.length ? ` (keep \`${f.key}\` for ${PLATFORM_LABEL[f.readElsewhere[0].platform]})` : ''}. Check the plugin's README for which value \`${target}\` expects.`)
  } else {
    steps.push(`Find the key ${f.packageName} ${f.version} expects for this setting in its README, and rename \`${f.key}\` in ${f.configPath} to it; if the setting is not needed, remove it.`)
  }
  steps.push(`Run \`npx cap sync${f.platforms.length === 1 ? ` ${f.platforms[0]}` : ''}\` and build a new native app. A config change ships in a store build, not over the air.`)
  steps.push(`On a device, run the flow that uses ${f.pluginId} and confirm it works.`)
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
  lines.push('', `Found by Mushi Mushi's native config check from ${repo.repoUrl} at ${repo.commitSha.slice(0, 7)}, reading the published ${f.packageName}@${f.version} package. No app code was run.`)
  return {
    summary: summary.slice(0, 200),
    description: lines.join('\n').slice(0, 8000),
    severity: f.kind === 'unread_on_platform' ? 'high' : 'medium',
    component: f.pluginId,
    tags: ['native_config', ...f.platforms, f.packageName].slice(0, 8),
    pattern_key: nativeConfigPatternKey(f),
    environment: {
      source: 'native-config',
      platform: f.platforms.length === 1 ? f.platforms[0] : 'native',
      pluginId: f.pluginId,
      key: f.key,
      kind: f.kind,
      platforms: f.platforms,
      configPath: f.configPath,
      configLine: f.configLine,
      package: f.packageName,
      version: f.version,
      sameRole: f.sameRole,
      commitSha: repo.commitSha,
    },
  }
}
