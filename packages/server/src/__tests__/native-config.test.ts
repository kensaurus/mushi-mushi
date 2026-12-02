/**
 * FILE: native-config.test.ts
 * PURPOSE: The native config check's pure core (ADR 0086).
 *          - glot.it's case (2026-12-02), reproduced with fake ids: the config
 *            sets plugins.GoogleAuth.serverClientId, and the plugin's Android
 *            source reads androidClientId, then clientId (call data aside),
 *            never serverClientId → one Android finding with file:line
 *            evidence and the fix; the corrected config → nothing;
 *          - platform-only keys by design, computed reads, keys named for
 *            another platform and docs that say "iOS only" are never flagged;
 *          - the config is read statically (conditional spreads, comments,
 *            JSON), plugin ids follow Capacitor's rules, the tarball reader
 *            checks integrity and long names.
 */

import { describe, expect, it } from 'vitest'
import { parseCapacitorConfig, isCapacitorConfigPath } from '../../supabase/functions/_shared/native-config/config-parse.ts'
import { pluginFacts, type PackageFile } from '../../supabase/functions/_shared/native-config/plugin-facts.ts'
import { checkNativeConfig, keyWords, pluginCandidates, reportForFinding, roleOf, shippedPlatforms } from '../../supabase/functions/_shared/native-config/check.ts'
import { fetchPackageFiles, gunzip, integrityMatches, untar } from '../../supabase/functions/_shared/native-config/tarball.ts'
import { fakePackageTarball, gzip, sri, tarOf } from './__stubs__/npm-tarball.ts'

// ── fixtures (fake ids only; the repo is public) ─────────────────────────────

const GLOT_CONFIG = `import type { CapacitorConfig } from "@capacitor/cli";
const googleWebClientId = process.env.NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() || "";
const googleIosClientId = process.env.NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() || "";

const config: CapacitorConfig = {
  appId: "com.example.app",
  webDir: "out",
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
    GoogleAuth: {
      scopes: ["profile", "email"],
      serverClientId: googleWebClientId,
      // iosClientId: the iOS OAuth client. A "}" in a comment must not end the block.
      ...(googleIosClientId ? { iosClientId: googleIosClientId } : {}),
      forceCodeForRefreshToken: true,
    },
  },
};

export default config;
`

const FIXED_CONFIG = GLOT_CONFIG.replace('serverClientId: googleWebClientId,', 'serverClientId: googleWebClientId,\n      androidClientId: googleWebClientId,')

/** The shape of @codetrix-studio/capacitor-google-auth 3.4.0-rc.4's sources, cut down. */
const GOOGLE_AUTH_FILES: PackageFile[] = [
  {
    path: 'android/src/main/java/com/example/googleauth/GoogleAuth.java',
    text: `package com.example.googleauth;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin()
public class GoogleAuth extends Plugin {
  @PluginMethod()
  public void initialize(final PluginCall call) {
    // get data from config
    String configClientId = getConfig().getString("androidClientId",
      getConfig().getString("clientId",
        this.getContext().getString(R.string.server_client_id)));
    boolean configForce = getConfig().getBoolean("forceCodeForRefreshToken", false);
    String configScopes = getConfig().getString("scopes", new String());
    // plugin-call data, not config
    String clientId = call.getData().getString("clientId", configClientId);
    String scopes = call.getString("scopes", configScopes);
    loadSignInClient(clientId, configForce, scopes);
  }
}
`,
  },
  {
    path: 'ios/Plugin/Plugin.swift',
    text: `import Capacitor
@objc(GoogleAuth)
public class GoogleAuth: CAPPlugin {
    func load() {
        forceAuthCode = getConfig().getBoolean("forceCodeForRefreshToken", false)
        let scopes = getConfigValue("scopes") as? [String] ?? []
    }
    func getClientIdValue() -> String? {
        if let clientId = getConfig().getString("iosClientId") { return clientId }
        else if let clientId = getConfig().getString("clientId") { return clientId }
        return nil
    }
    func getServerClientIdValue() -> String? {
        if let serverClientId = getConfig().getString("serverClientId") { return serverClientId }
        return nil
    }
}
`,
  },
  { path: 'ios/Plugin/Plugin.m', text: 'CAP_PLUGIN(GoogleAuth, "GoogleAuth",\n  CAP_PLUGIN_METHOD(signIn, CAPPluginReturnPromise);\n)\n' },
  {
    path: 'dist/esm/definitions.d.ts',
    text: `declare module '@capacitor/cli' {
  interface PluginsConfig {
    GoogleAuth: {
      /** Specific client ID key for Android */
      androidClientId?: string;
      /** This ClientId used for offline access and server side handling */
      serverClientId?: string;
    };
  }
}
`,
  },
  { path: 'dist/esm/web.js', text: 'export class GoogleAuthWeb { async initialize(options) { this.options = options } }\n' },
]

/** Push notifications: presentationOptions is read on iOS only, by design. */
const PUSH_FILES: PackageFile[] = [
  { path: 'android/src/main/java/com/capacitorjs/push/PushNotificationsPlugin.java', text: '@CapacitorPlugin(name = "PushNotifications", permissions = { @Permission(strings = {}, alias = "receive") })\npublic class PushNotificationsPlugin extends Plugin {\n  void load() { boolean x = getConfig().getBoolean("someAndroidFlag", false); }\n}\n' },
  { path: 'ios/Sources/PushNotificationsPlugin/PushNotificationsPlugin.swift', text: 'public class PushNotificationsPlugin: CAPPlugin, CAPBridgedPlugin {\n  public let jsName = "PushNotifications"\n  func load() { let o = getConfig().getArray("presentationOptions") }\n}\n' },
]

const GOOGLE = pluginFacts('@example/capacitor-google-auth', '3.4.0-rc.4', GOOGLE_AUTH_FILES)
const PUSH = pluginFacts('@capacitor/push-notifications', '8.1.2', PUSH_FILES)

function run(configText: string, packages = [GOOGLE, PUSH], shipped: Array<'android' | 'ios'> = ['android', 'ios']) {
  return checkNativeConfig({ configPath: 'capacitor.config.ts', config: parseCapacitorConfig(configText), shipped, packages })
}

// ── glot.it's case ───────────────────────────────────────────────────────────

describe('glot.it GoogleAuth case', () => {
  it('flags serverClientId on Android only, with the keys Android reads and where', () => {
    const out = run(GLOT_CONFIG)
    expect(out.findings).toHaveLength(1)
    const f = out.findings[0]
    expect(f).toMatchObject({ pluginId: 'GoogleAuth', key: 'serverClientId', kind: 'unread_on_platform', platforms: ['android'], configLine: 14, sameRole: ['androidClientId', 'clientId'] })
    expect(f.readsOn.android!.map((r) => `${r.key}:${r.line}`)).toEqual(['androidClientId:12', 'clientId:13', 'forceCodeForRefreshToken:15', 'scopes:16'])
    expect(f.readElsewhere).toEqual([expect.objectContaining({ platform: 'ios', key: 'serverClientId', file: 'ios/Plugin/Plugin.swift', line: 14 })])
  })

  it('writes a plain report a fix agent can act on in one pass', () => {
    const r = reportForFinding(run(GLOT_CONFIG).findings[0], { repoUrl: 'https://github.com/example/app', commitSha: 'abcdef1234567' })
    expect(r.summary).toBe('Android GoogleAuth ignores serverClientId in capacitor.config.ts: the plugin reads androidClientId or clientId, not serverClientId')
    expect(r.severity).toBe('high')
    expect(r.pattern_key).toBe('native_config:GoogleAuth:serverClientId')
    expect(r.description).toContain('`plugins.GoogleAuth.serverClientId` (line 14)')
    expect(r.description).toContain('android/src/main/java/com/example/googleauth/GoogleAuth.java:12')
    expect(r.description).toContain('https://unpkg.com/@example/capacitor-google-auth@3.4.0-rc.4/android/src/main/java/com/example/googleauth/GoogleAuth.java#L12')
    expect(r.description).toContain('add `androidClientId` with the value you meant `serverClientId` to carry on Android (keep `serverClientId` for iOS)')
    expect(r.description).toContain('npx cap sync android')
    expect(r.environment).toMatchObject({ pluginId: 'GoogleAuth', key: 'serverClientId', platforms: ['android'], package: '@example/capacitor-google-auth', version: '3.4.0-rc.4' })
  })

  it('does not flag the corrected config', () => {
    expect(run(FIXED_CONFIG).findings).toEqual([])
  })

  it('does not flag an app that ships no Android project', () => {
    expect(run(GLOT_CONFIG, [GOOGLE, PUSH], ['ios']).findings).toEqual([])
  })
})

// ── never a guess ────────────────────────────────────────────────────────────

describe('only confident findings', () => {
  it('leaves a key read on one platform by design alone (presentationOptions)', () => {
    const out = run(GLOT_CONFIG)
    expect(out.findings.map((f) => f.key)).not.toContain('presentationOptions')
  })

  it('flags a key no platform reads (a typo)', () => {
    const out = run(GLOT_CONFIG.replace('forceCodeForRefreshToken: true', 'forceCodeForRefreshTokn: true'))
    const typo = out.findings.find((f) => f.key === 'forceCodeForRefreshTokn')
    expect(typo).toMatchObject({ kind: 'unread_everywhere', platforms: ['android', 'ios'] })
    expect(reportForFinding(typo!, { repoUrl: 'u', commitSha: 'abcdef1' }).severity).toBe('medium')
  })

  it('says unknown, not ignored, when the plugin reads a computed key', () => {
    const dynamic = pluginFacts('@example/capacitor-google-auth', '9.0.0', [
      { path: GOOGLE_AUTH_FILES[0].path, text: GOOGLE_AUTH_FILES[0].text.replace('getConfig().getBoolean("forceCodeForRefreshToken", false)', 'getConfig().getBoolean(prefix + "Force", false)') },
      ...GOOGLE_AUTH_FILES.slice(1),
    ])
    const out = run(GLOT_CONFIG, [dynamic, PUSH])
    expect(out.findings).toEqual([])
    expect(out.unknown).toContainEqual(expect.objectContaining({ pluginId: 'GoogleAuth', platform: 'android' }))
  })

  it('resolves a constant key and does not call it computed', () => {
    const constKey = pluginFacts('@example/capacitor-google-auth', '9.0.1', [
      { path: GOOGLE_AUTH_FILES[0].path, text: GOOGLE_AUTH_FILES[0].text.replace('getConfig().getString("clientId",', 'getConfig().getString(CLIENT_ID_KEY,').replace('public class GoogleAuth extends Plugin {', 'public class GoogleAuth extends Plugin {\n  private static final String CLIENT_ID_KEY = "clientId";') },
      ...GOOGLE_AUTH_FILES.slice(1),
    ])
    expect(constKey.platforms.android!.dynamic).toEqual([])
    expect(constKey.platforms.android!.reads.map((r) => r.key)).toContain('clientId')
    expect(run(GLOT_CONFIG, [constKey, PUSH]).findings).toHaveLength(1)
  })

  it('does not flag a key named for the other platform, or one its docs mark iOS-only', () => {
    const withIosKey = run(GLOT_CONFIG.replace('serverClientId: googleWebClientId,', 'iosServerClientId: googleWebClientId,'), [
      pluginFacts('@example/capacitor-google-auth', '9.0.2', GOOGLE_AUTH_FILES.map((f) => ({ ...f, text: f.text.replace('getString("serverClientId")', 'getString("iosServerClientId")') }))),
      PUSH,
    ])
    expect(withIosKey.findings).toEqual([])
    const iosDocs = pluginFacts('@example/capacitor-google-auth', '9.0.3', GOOGLE_AUTH_FILES.map((f) => ({ ...f, text: f.text.replace('This ClientId used for offline access and server side handling', 'Only available on iOS.') })))
    expect(run(GLOT_CONFIG, [iosDocs, PUSH]).findings).toEqual([])
  })

  it('does not flag a key that is a string literal anywhere in that platform (an API we do not know)', () => {
    const literal = pluginFacts('@example/capacitor-google-auth', '9.0.4', [
      { path: GOOGLE_AUTH_FILES[0].path, text: GOOGLE_AUTH_FILES[0].text.replace('loadSignInClient(', 'Object x = readSetting(bridge, "serverClientId"); loadSignInClient(') },
      ...GOOGLE_AUTH_FILES.slice(1),
    ])
    expect(run(GLOT_CONFIG, [literal, PUSH]).findings).toEqual([])
  })

  it('says unknown when the plugins block or a plugin is built elsewhere', () => {
    expect(run('export default { appId: "x", plugins: buildPlugins() }').unknown[0]).toMatchObject({ pluginId: '*' })
    const out = run('export default { plugins: { GoogleAuth: googleConfig(), PushNotifications: { presentationOptions: [] } } }')
    expect(out.findings).toEqual([])
    expect(out.unknown).toContainEqual(expect.objectContaining({ pluginId: 'GoogleAuth', why: expect.stringContaining('built elsewhere') }))
  })

  it('counts a read of another plugin\'s block (core SystemBars reads Keyboard.resizeOnFullScreen)', () => {
    const core = pluginFacts('@capacitor/android', '8.5.2', [
      { path: 'capacitor/src/main/java/com/getcapacitor/plugin/SystemBars.java', text: '@CapacitorPlugin\npublic class SystemBars extends Plugin {\n  void load() { boolean k = bridge.getConfig().getPluginConfiguration("Keyboard").getBoolean("resizeOnFullScreen", false); String s = getConfig().getString("style", "DEFAULT"); }\n}\n' },
      { path: 'capacitor/src/main/java/com/getcapacitor/Plugin.java', text: 'public class Plugin {\n  public PluginConfig getConfig() { return bridge.getConfig().getPluginConfiguration(handle.getId()); }\n  public Object getConfigValue(String key) { return getConfig().getConfigJSON().opt(key); }\n}\n' },
    ])
    expect(core.platforms.android!.ids).toEqual(['SystemBars'])
    expect(core.platforms.android!.dynamic).toEqual([])
    expect(core.platforms.android!.crossDynamic).toBe(false)
    expect(core.platforms.android!.reads.map((r) => `${r.plugin}.${r.key}`)).toEqual(['Keyboard.resizeOnFullScreen', 'SystemBars.style'])
    const keyboard = pluginFacts('@capacitor/keyboard', '8.0.5', [
      { path: 'android/src/main/java/com/capacitorjs/keyboard/KeyboardPlugin.java', text: '@CapacitorPlugin(name = "Keyboard")\npublic class KeyboardPlugin extends Plugin { void load() { String r = getConfig().getString("resize", "native"); } }\n' },
      { path: 'ios/Sources/KeyboardPlugin/Keyboard.swift', text: 'public class KeyboardPlugin: CAPPlugin { public let jsName = "Keyboard"\n func load() { let r = getConfig().getString("resize"); let f = getConfig().getBoolean("resizeOnFullScreen", false) } }\n' },
    ])
    const out = checkNativeConfig({ configPath: 'capacitor.config.ts', config: parseCapacitorConfig('export default { plugins: { Keyboard: { resize: "body", resizeOnFullScreen: true } } }'), shipped: ['android', 'ios'], packages: [core, keyboard] })
    expect(out.findings).toEqual([])
  })
})

// ── reading the config ───────────────────────────────────────────────────────

describe('parseCapacitorConfig', () => {
  it('reads keys, lines and conditional spreads without running the file', () => {
    const p = parseCapacitorConfig(GLOT_CONFIG)
    expect(p.pluginsOpaque).toBe(false)
    const g = p.plugins.find((x) => x.id === 'GoogleAuth')!
    expect(g.keys.map((k) => `${k.key}@${k.line}${k.conditional ? '?' : ''}`)).toEqual(['scopes@13', 'serverClientId@14', 'iosClientId@16?', 'forceCodeForRefreshToken@17'])
    expect(g.partial).toBe(false)
  })

  it('reads capacitor.config.json', () => {
    const p = parseCapacitorConfig('{\n  "appId": "x",\n  "plugins": {\n    "GoogleAuth": {\n      "serverClientId": "123-fake.apps.googleusercontent.com"\n    }\n  }\n}\n')
    expect(p.plugins).toEqual([{ id: 'GoogleAuth', line: 4, keys: [{ key: 'serverClientId', line: 5, conditional: false }], opaque: false, partial: false }])
  })

  it('marks a plugin partial when a variable is spread into it', () => {
    const p = parseCapacitorConfig('export default { plugins: { GoogleAuth: { ...shared, scopes: [] } } }')
    expect(p.plugins[0]).toMatchObject({ id: 'GoogleAuth', partial: true, keys: [expect.objectContaining({ key: 'scopes' })] })
  })

  it('knows the source config from generated copies', () => {
    expect(isCapacitorConfigPath('capacitor.config.ts')).toBe(true)
    expect(isCapacitorConfigPath('apps/app/capacitor.config.json')).toBe(true)
    expect(isCapacitorConfigPath('android/app/src/main/assets/capacitor.config.json')).toBe(false)
  })
})

// ── plugin ids and candidates ────────────────────────────────────────────────

describe('plugin facts', () => {
  it('names a plugin by its class when @CapacitorPlugin has no name, and skips nested annotations', () => {
    expect(GOOGLE.platforms.android!.ids).toEqual(['GoogleAuth'])
    expect(PUSH.platforms.android!.ids).toEqual(['PushNotifications'])
    expect(PUSH.platforms.ios!.ids).toEqual(['PushNotifications'])
    expect(GOOGLE.platforms.ios!.ids).toEqual(['GoogleAuth'])
  })

  it('never counts plugin-call data as config', () => {
    const keys = GOOGLE.platforms.android!.reads.map((r) => r.key)
    expect(keys).toEqual(['androidClientId', 'clientId', 'forceCodeForRefreshToken', 'scopes'])
  })

  it('reads Kotlin plugins through the config property', () => {
    const kt = pluginFacts('@example/capacitor-kt', '1.0.0', [{ path: 'android/src/main/java/x/Thing.kt', text: '@CapacitorPlugin(name = "Thing")\nclass ThingPlugin : Plugin() {\n  override fun load() { val a = config.getString("apiKey") }\n}\n' }])
    expect(kt.platforms.android).toMatchObject({ ids: ['Thing'], reads: [expect.objectContaining({ plugin: 'Thing', key: 'apiKey', line: 3 })] })
  })

  it('picks the core platforms and plugin-like packages first', () => {
    const c = pluginCandidates([{ name: 'react', version: '19.0.0' }, { name: '@capacitor/cli', version: '8.5.2' }, { name: '@codetrix-studio/capacitor-google-auth', version: '3.4.0-rc.4' }, { name: '@capacitor/android', version: '8.5.2' }, { name: '@capacitor/haptics', version: '8.0.2' }], ['GoogleAuth'])
    expect(c.map((x) => x.name)).toEqual(['@capacitor/android', '@codetrix-studio/capacitor-google-auth', '@capacitor/haptics'])
  })

  it('knows which platforms an app ships', () => {
    expect(shippedPlatforms('capacitor.config.ts', ['android/app/build.gradle', 'ios/App/App.xcodeproj/project.pbxproj'])).toEqual(['android', 'ios'])
    expect(shippedPlatforms('capacitor.config.ts', ['ios/App/App.xcodeproj/project.pbxproj'], ['@capacitor/android'])).toEqual(['ios'])
    // No native project in the repo (generated in CI): the installed platforms count.
    expect(shippedPlatforms('capacitor.config.ts', ['src/main.ts'], ['@capacitor/android', '@capacitor/ios'])).toEqual(['android', 'ios'])
  })

  it('splits key words and roles', () => {
    expect(keyWords('serverClientId')).toEqual(['server', 'client', 'id'])
    expect(roleOf('serverClientId')).toBe('clientid')
    expect(roleOf('smallIcon')).toBeNull()
  })
})

// ── the tarball ──────────────────────────────────────────────────────────────

describe('tarball', () => {
  it('reads ustar entries, pax long names, and keeps only what the facts need', async () => {
    const long = `package/android/src/main/java/${'very/'.repeat(25)}Long.java`
    const tar = tarOf([
      { name: 'package/package.json', text: '{"name":"x"}' },
      { name: 'pax', text: `${long.length + 9} path=${long}\n`, type: 'x' },
      { name: 'ignored-short-name', text: '@CapacitorPlugin(name = "Long")\nclass LongPlugin {}' },
      { name: 'package/README.md', text: '# readme' },
    ])
    const files = untar(await gunzip(await gzip(tar)))
    expect(files.map((f) => f.path)).toEqual(['package.json', long.replace('package/', '')])
  })

  it('refuses a tarball that does not match its published integrity', async () => {
    const gz = await fakePackageTarball(GOOGLE_AUTH_FILES)
    expect(await integrityMatches(gz, await sri(gz))).toBe(true)
    expect(await integrityMatches(gz, await sri(new Uint8Array([1, 2, 3])))).toBe(false)
    const fetcher = async (url: string) =>
      url.endsWith('.tgz') ? new Response(gz) : Response.json({ dist: { tarball: 'https://registry.npmjs.org/@example/capacitor-google-auth/-/capacitor-google-auth-3.4.0-rc.4.tgz', integrity: await sri(new Uint8Array([9])) } })
    await expect(fetchPackageFiles('@example/capacitor-google-auth', '3.4.0-rc.4', fetcher)).rejects.toThrow('does not match its published integrity')
  })

  it('fetches name@version from the public registry and reads the same facts', async () => {
    const gz = await fakePackageTarball(GOOGLE_AUTH_FILES)
    const urls: string[] = []
    const fetcher = async (url: string) => {
      urls.push(url)
      return url.endsWith('.tgz') ? new Response(gz) : Response.json({ dist: { tarball: 'https://registry.npmjs.org/@example/capacitor-google-auth/-/capacitor-google-auth-3.4.0-rc.4.tgz', integrity: await sri(gz) } })
    }
    const pkg = await fetchPackageFiles('@example/capacitor-google-auth', '3.4.0-rc.4', fetcher)
    expect(urls[0]).toBe('https://registry.npmjs.org/@example%2fcapacitor-google-auth/3.4.0-rc.4')
    expect(pluginFacts('@example/capacitor-google-auth', '3.4.0-rc.4', pkg.files).platforms).toEqual(GOOGLE.platforms)
  })

  it('refuses a name that is not one npm package before any request', async () => {
    const urls: string[] = []
    const fetcher = async (url: string) => { urls.push(url); return new Response('') }
    await expect(fetchPackageFiles('@example/a/b', '1.0.0', fetcher)).rejects.toThrow('not an npm name@version')
    await expect(fetchPackageFiles('../evil', '1.0.0', fetcher)).rejects.toThrow('not an npm name@version')
    expect(urls).toEqual([])
  })
})
