/**
 * FILE: apps/admin/src/lib/sdkSnippets.ts
 * PURPOSE: Single source of truth for the per-framework `npm install` + init
 *          snippet shown by the bug-capture web SDK install affordance and
 *          the live configurator. Lives in lib/ (not in any one page) because
 *          the same snippets render in four places — Onboarding Card 4,
 *          ProjectsPage per-project, Settings → SDK & connection, and McpPage — and we
 *          want copy/version drift between them to be impossible by
 *          construction.
 *
 *          The shape mirrors the real `MushiWidgetConfig` + `MushiCaptureConfig`
 *          interfaces in `packages/core/src/types.ts`. If those grow new
 *          options, mirror them here so the configurator stays honest.
 */

import type { ProjectMushiEnvVars } from './projectMushiEnv'
import { mushiEnvVarsForProject } from './projectMushiEnv'
import { ownServerAddress } from './ownServer'
import { parseAccentColour } from './widgetAccent'

/** Escape text for a double-quoted HTML attribute in a pasted snippet. */
function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Mirror of `MushiWidgetConfig.position` from packages/core. */
export type WidgetPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

/** Mirror of `MushiWidgetConfig.theme`. `inherit` follows the host page's own light/dark marker. */
export type WidgetTheme = 'auto' | 'light' | 'dark' | 'inherit'

/** Mirror of `MushiWidgetConfig.trigger`. */
export type WidgetTrigger = 'auto' | 'banner' | 'edge-tab' | 'attach' | 'manual' | 'hidden'
export type BannerVariant = 'neon' | 'brand' | 'subtle'
export type BannerPosition = 'top' | 'bottom'

/** Mirror of `MushiCaptureConfig.screenshot`. */
export type ScreenshotMode = 'on-report' | 'auto' | 'off'

/**
 * Options the configurator UI exposes. A subset of the full SDK config —
 * we expose what a typical first-time integrator wants to tune visually.
 * Everything else (zIndex, locale, replay, proactive triggers) is left to
 * code-level configuration so the preview stays focused.
 */
export interface SdkPreviewConfig {
  position: WidgetPosition
  theme: WidgetTheme
  trigger: WidgetTrigger
  triggerText: string
  /**
   * Brand colour of the widget's one filled action (Send), focus rings and
   * the launcher underline, as `#rrggbb`. '' = auto: the widget matches the
   * host site. Served at runtime (`widget.accent`), never baked into the
   * framework snippets (code would win over the console, ADR 0068).
   */
  accent: string
  /** CSS selector used when trigger === 'attach'. Only emitted in the
   *  snippet when non-empty. Defaults to '' so omitted = pick at runtime. */
  attachToSelector: string
  /** Config for the header-banner launcher. Only used when trigger === 'banner'. */
  bannerVariant: BannerVariant
  bannerPosition: BannerPosition
  bannerMessage: string
  bannerLabel: string
  bannerBugCta: string
  bannerFeatureCta: boolean
  /**
   * Privacy caption shown under the screenshot preview before submit.
   * `true` = show the SDK's localized default caption, `false` = hide it,
   * a string = custom caption copy.
   */
  screenshotSensitiveHint: boolean | string
  capture: {
    console: boolean
    network: boolean
    performance: boolean
    screenshot: ScreenshotMode
    elementSelector: boolean
  }
  native: {
    triggerMode: 'shake' | 'button' | 'both' | 'none'
    minDescriptionLength: number
  }
}

/** Defaults match `MushiWidget` constructor defaults in packages/web/src/widget.ts
 *  so a zero-config user sees the same widget the snippet describes. */
export const DEFAULT_SDK_CONFIG: SdkPreviewConfig = {
  position: 'bottom-right',
  theme: 'auto',
  trigger: 'auto',
  triggerText: '\u{1F41B}',
  accent: '',
  attachToSelector: '',
  bannerVariant: 'brand',
  bannerPosition: 'top',
  bannerMessage: '',
  bannerLabel: '',
  bannerBugCta: '',
  bannerFeatureCta: true,
  screenshotSensitiveHint: true,
  capture: {
    console: true,
    network: true,
    performance: false,
    screenshot: 'on-report',
    elementSelector: false,
  },
  native: {
    triggerMode: 'both',
    minDescriptionLength: 20,
  },
}

/**
 * Order matters — this is the tab strip order in `SdkInstallCard`. Web
 * frameworks come first (most users), then mobile (RN / Expo / Capacitor),
 * then server-side (Node / Express / Fastify / Hono), then the vanilla
 * escape hatch last.
 */
export const FRAMEWORKS = [
  'loader',
  'react',
  'vue',
  'svelte',
  'react-native',
  'expo',
  'capacitor',
  'node',
  'express',
  'fastify',
  'hono',
  'vanilla',
] as const
export type Framework = (typeof FRAMEWORKS)[number]

/**
 * The universal loader: a single `<script async>` tag that needs NO build
 * step, NO npm install, and NO env-var inlining. Credentials ride on
 * `data-project` / `data-key` attributes (Sentry/Canny/Featurebase pattern),
 * so it works on plain HTML, Rails/ERB, Django templates, WordPress, Webflow,
 * or any server-rendered page. This is the "fastest path" default tab and the
 * answer to "it doesn't show up on HTTP / non-bundler stacks".
 *
 * The URL is the IIFE build that `@mushi-mushi/web` already publishes to npm
 * (tsup entry `mushi.loader` → `dist/mushi.loader.global.js`), served by
 * jsDelivr and pinned to the major version so minor and patch releases flow
 * through (sdkSnippets.test.ts fails when packages/web moves to a new major).
 * There is no Mushi-hosted CDN host; a bare `unpkg.com/@mushi-mushi/web` would
 * resolve to the CommonJS `main` and throw inside a `<script>` tag, which is
 * why the full file path is spelled out. Keep this byte-identical to the
 * header comment in packages/web/src/loader.ts.
 */
export const LOADER_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@mushi-mushi/web@1/dist/mushi.loader.global.js'

/**
 * Frameworks that ship a native runtime (mobile / hybrid). Used by the
 * configurator to (a) hide the web-only "screenshot" / "elementSelector"
 * controls that don't apply, and (b) route the configured `native.triggerMode`
 * into the snippet instead of the `widget.trigger` web mapping.
 * @internal Exported for tests only.
 */
export const MOBILE_FRAMEWORKS = ['react-native', 'expo', 'capacitor'] as const
export type MobileFramework = (typeof MOBILE_FRAMEWORKS)[number]

export function isMobileFramework(fw: Framework): fw is MobileFramework {
  return (MOBILE_FRAMEWORKS as readonly string[]).includes(fw)
}

/**
 * Server-side runtimes: use `mushi-mushi/node` instead of the browser SDK.
 * The widget preview and configurator don't apply to these — only the install
 * command and code snippet are shown.
 */
const SERVER_FRAMEWORKS = ['node', 'express', 'fastify', 'hono'] as const
export type ServerFramework = (typeof SERVER_FRAMEWORKS)[number]

export function isServerFramework(fw: Framework): fw is ServerFramework {
  return (SERVER_FRAMEWORKS as readonly string[]).includes(fw)
}

// Not "mushi_xxx": that read like a real key and was pasted as one
// (first-time user test, 2026-10-28). This cannot pass for a key.
const API_KEY_PLACEHOLDER = 'YOUR_SDK_KEY'

function isExpoBuildTimeEnv(env: ProjectMushiEnvVars): boolean {
  return env.projectIdVar.startsWith('EXPO_PUBLIC_')
}

function mobileEnvBlock(env: ProjectMushiEnvVars, projectId: string, apiKey: string, own: string | null): string {
  const endpointLine = own && env.endpointVar ? `${env.endpointVar}=${own}\n` : ''
  return `# Paste into ${env.envFileHint ?? 'apps/mobile/.env.local'} (gitignored).
# EXPO_PUBLIC_* is compile-time — OTA cannot inject it; rebuild store apps after changing.
${env.projectIdVar}=${projectId}
${env.apiKeyVar}=${apiKey}
${endpointLine}`
}

function mobileProviderProps(
  env: ProjectMushiEnvVars,
  projectId: string,
  key: string,
  configProp: string,
  own: string | null,
): { header: string; props: string } {
  if (isExpoBuildTimeEnv(env)) {
    return {
      header: `${mobileEnvBlock(env, projectId, key, own)}
import { MushiProvider } from '@mushi-mushi/react-native'

const PROJECT_ID = process.env.${env.projectIdVar} ?? ''
const API_KEY = process.env.${env.apiKeyVar} ?? ''`,
      props: `      projectId={PROJECT_ID}
      apiKey={API_KEY}${own ? `\n      apiEndpoint={process.env.${env.endpointVar}}` : ''}${configProp}`,
    }
  }
  return {
    header: `import { MushiProvider } from '@mushi-mushi/react-native'`,
    props: `      projectId="${projectId}"
      apiKey="${key}"${own ? `\n      apiEndpoint="${own}"` : ''}${configProp}`,
  }
}

export function frameworkLabel(fw: Framework): string {
  if (fw === 'loader') return 'Script tag'
  if (fw === 'vanilla') return 'Vanilla JS'
  if (fw === 'react-native') return 'React Native'
  if (fw === 'capacitor') return 'Capacitor'
  if (fw === 'node') return 'Node.js'
  if (fw === 'express') return 'Express'
  if (fw === 'fastify') return 'Fastify'
  if (fw === 'hono') return 'Hono'
  return fw.charAt(0).toUpperCase() + fw.slice(1)
}

/** The language label on the code panel for each framework's snippet ("html" for the Script tag, not "tsx"). */
const CODE_LANG_BY_FRAMEWORK: Record<Framework, string> = {
  loader: 'html',
  react: 'tsx',
  'react-native': 'tsx',
  expo: 'tsx',
  capacitor: 'ts',
  vue: 'vue',
  svelte: 'svelte',
  vanilla: 'html',
  // Server-side: instrument files are TypeScript.
  node: 'ts',
  express: 'ts',
  fastify: 'ts',
  hono: 'ts',
}

export function snippetLanguage(fw: Framework): string {
  return CODE_LANG_BY_FRAMEWORK[fw]
}

/** The `npm install` command for the chosen framework.
 *  - Every web and server framework installs the one `mushi-mushi` package:
 *    the browser SDK is its root export and the framework bindings are
 *    subpaths (`mushi-mushi/react`, `/vue`, `/svelte`, `/angular`, `/node`).
 *  - Mobile (react-native / expo / capacitor) ships the native runtime in a
 *    dedicated scoped package, because native code must be a top-level app
 *    dependency. Capacitor users on the WebView can additionally add
 *    `mushi-mushi` (covered in the docs migration guide). */
export function installCommand(fw: Framework): string {
  // The loader needs no package manager — paste the <script> tag and done.
  if (fw === 'loader') return '# No install needed'
  if (fw === 'react-native') return 'npm install @mushi-mushi/react-native'
  if (fw === 'expo') return 'npx expo install @mushi-mushi/react-native expo-sensors'
  if (fw === 'capacitor') return 'npm install @mushi-mushi/capacitor && npx cap sync'
  // React, Vue, Svelte, vanilla and every server runtime: one package.
  return 'npm install mushi-mushi'
}

/* ── Snippet rendering ──────────────────────────────────────────────────
   We build the config object as a string of TS-ish key:value lines so the
   output reads like hand-written code (no JSON.stringify pretty-printing
   noise like quoted keys). Lines are emitted only when the value differs
   from the default — that way a user who keeps every default sees a clean
   one-liner snippet, while someone tweaking three options gets exactly
   three extra lines. */

function captureLines(c: SdkPreviewConfig['capture'], indent: string): string {
  const d = DEFAULT_SDK_CONFIG.capture
  const lines: string[] = []
  if (c.console !== d.console) lines.push(`${indent}  console: ${c.console},`)
  if (c.network !== d.network) lines.push(`${indent}  network: ${c.network},`)
  if (c.performance !== d.performance) lines.push(`${indent}  performance: ${c.performance},`)
  if (c.screenshot !== d.screenshot) lines.push(`${indent}  screenshot: '${c.screenshot}',`)
  if (c.elementSelector !== d.elementSelector) lines.push(`${indent}  elementSelector: ${c.elementSelector},`)
  if (lines.length === 0) return ''
  return `${indent}capture: {\n${lines.join('\n')}\n${indent}},\n`
}

function widgetLines(cfg: SdkPreviewConfig, indent: string): string {
  const d = DEFAULT_SDK_CONFIG
  const lines: string[] = []
  if (cfg.position !== d.position) lines.push(`${indent}  position: '${cfg.position}',`)
  if (cfg.theme !== d.theme) lines.push(`${indent}  theme: '${cfg.theme}',`)
  if (cfg.trigger !== d.trigger) lines.push(`${indent}  trigger: '${cfg.trigger}',`)
  // Emit attachToSelector only when trigger is 'attach' and a value was provided.
  if (cfg.trigger === 'attach' && cfg.attachToSelector.trim()) {
    lines.push(`${indent}  attachToSelector: ${JSON.stringify(cfg.attachToSelector.trim())},`)
  }
  // Empty / whitespace-only input means "I cleared the box" — the preview
  // already falls back to the default 🐛 in that case (see SdkInstallCard's
  // `config.triggerText.trim() ? config.triggerText : '\u{1F41B}'`, which
  // uses the SAME trim-then-fallback rule as the line below). Emitting
  // `triggerText: ""` here would break the WYSIWYG promise: the SDK
  // constructor used to take that empty string verbatim and render an
  // invisible trigger button. Treat empty as "unset" so what users see
  // is what they get.
  //
  // We compare the trimmed value to the default but emit the ORIGINAL
  // (untrimmed) string via JSON.stringify, so a deliberate ` Report `
  // round-trips exactly — preview, snippet, and SDK all preserve the
  // surrounding whitespace.
  if (cfg.triggerText.trim() && cfg.triggerText !== d.triggerText) {
    lines.push(`${indent}  triggerText: ${JSON.stringify(cfg.triggerText)},`)
  }
  // Only reached when the person locks the look in code (ADR 0068).
  const accent = parseAccentColour(cfg.accent)
  if (accent) lines.push(`${indent}  accent: '${accent}',`)
  // Screenshot privacy caption. Default (`true`) is omitted; `false` hides the
  // caption and a string supplies custom copy.
  if (cfg.screenshotSensitiveHint !== d.screenshotSensitiveHint) {
    const hint =
      typeof cfg.screenshotSensitiveHint === 'string'
        ? cfg.screenshotSensitiveHint.trim()
        : cfg.screenshotSensitiveHint
    if (typeof hint === 'string') {
      if (hint) lines.push(`${indent}  screenshotSensitiveHint: ${JSON.stringify(hint)},`)
    } else {
      lines.push(`${indent}  screenshotSensitiveHint: ${hint},`)
    }
  }
  if (cfg.trigger === 'banner') {
    const bannerLines: string[] = []
    if (cfg.bannerVariant !== d.bannerVariant) bannerLines.push(`${indent}    variant: '${cfg.bannerVariant}',`)
    if (cfg.bannerPosition !== d.bannerPosition) bannerLines.push(`${indent}    position: '${cfg.bannerPosition}',`)
    if (cfg.bannerMessage.trim()) bannerLines.push(`${indent}    message: ${JSON.stringify(cfg.bannerMessage.trim())},`)
    if (cfg.bannerLabel.trim()) bannerLines.push(`${indent}    label: ${JSON.stringify(cfg.bannerLabel.trim())},`)
    if (cfg.bannerBugCta.trim()) bannerLines.push(`${indent}    bugCta: ${JSON.stringify(cfg.bannerBugCta.trim())},`)
    if (!cfg.bannerFeatureCta) bannerLines.push(`${indent}    featureCta: false,`)
    if (bannerLines.length > 0) {
      lines.push(`${indent}  bannerConfig: {\n${bannerLines.join('\n')}\n${indent}  },`)
    }
  }
  if (lines.length === 0) return ''
  return `${indent}widget: {\n${lines.join('\n')}\n${indent}},\n`
}

/**
 * The line a web snippet carries instead of the look settings. The web SDK
 * reads them from the console at startup (GET /v1/sdk/config), and a value in
 * code would win over the console for good (ADR 0068), so by default the
 * snippets leave them out.
 */
const LOOK_FROM_CONSOLE_NOTE =
  'Look and position come from the Mushi console; set them here only to lock them.'

export interface RenderSnippetOptions {
  /**
   * Bake the configurator's look, launcher and capture choices into the web
   * snippets ("Lock these settings in my code"). Off by default: the console
   * serves them at runtime, and code values would pin them (ADR 0068).
   * Mobile and server snippets always carry their options: those SDKs do not
   * read the console's runtime config.
   */
  lockInCode?: boolean
  /** The API this console talks to; the snippet names it unless the SDK sends there by itself. */
  endpoint?: string
}

/** Build the per-framework init snippet. Web snippets carry only the project
 *  id and key unless `options.lockInCode` bakes the chosen config in; mobile
 *  snippets always carry their native options. On an own server every snippet
 *  also names that server (lib/ownServer). */
export function renderSnippet(
  fw: Framework,
  projectId: string,
  apiKey?: string | null,
  cfg: SdkPreviewConfig = DEFAULT_SDK_CONFIG,
  /** Unused since ADR 0072: the snippet follows the framework, never the app's name. */
  _projectSlug?: string | null,
  /**
   * The app's bundler: read from its repository, or picked by the user under
   * the React tab. React apps on Vite or Next then read the id and key from
   * env vars (with the `.env.local` lines), the way those apps keep config.
   * Unknown keeps the inline snippet: it is never guessed to be Vite.
   */
  bundler?: 'vite' | 'next' | null,
  options: RenderSnippetOptions = {},
): string {
  const key = apiKey || API_KEY_PLACEHOLDER
  // An Expo app reads EXPO_PUBLIC_* at build time (ADR 0072: by framework, for every Expo app).
  const env = mushiEnvVarsForProject({ framework: fw === 'expo' ? 'expo' : null })
  const lock = options.lockInCode === true
  const own = ownServerAddress(options.endpoint)
  /** The address next to the key, for snippets that hold their values inline. */
  const ownLine = (indent: string) => (own ? `${indent}apiEndpoint: '${own}',\n` : '')
  /** Web config lines: the chosen settings when locked, else the console note. */
  const webExtras = (indent: string) =>
    lock ? `${widgetLines(cfg, indent)}${captureLines(cfg.capture, indent)}` : `${indent}  // ${LOOK_FROM_CONSOLE_NOTE}\n`

  // ── Universal loader (no build step) ────────────────────────────────────
  // Emits a single async <script> tag. Optional widget/capture tuning rides
  // on data-* attributes so non-JS stacks (Rails, Django, WordPress) still
  // get a fully-configured widget without touching a bundler.
  if (fw === 'loader') {
    const attrs: string[] = [
      `  src="${LOADER_CDN_URL}"`,
      `  data-project="${projectId}"`,
      `  data-key="${key}"`,
    ]
    if (own) attrs.push(`  data-endpoint="${escapeHtmlAttr(own)}"`)
    const required = attrs.length
    if (!lock) {
      return `<!-- Paste into your <head>. No build step, no npm install. -->
<!-- ${LOOK_FROM_CONSOLE_NOTE.replace('set them here', 'add data-* attributes')} -->
<script async
${attrs.join('\n')}
></script>`
    }
    if (cfg.trigger !== DEFAULT_SDK_CONFIG.trigger) attrs.push(`  data-trigger="${cfg.trigger}"`)
    if (cfg.theme !== DEFAULT_SDK_CONFIG.theme) attrs.push(`  data-theme="${cfg.theme}"`)
    if (cfg.position !== DEFAULT_SDK_CONFIG.position) attrs.push(`  data-position="${cfg.position}"`)
    if (cfg.trigger === 'banner') {
      if (cfg.bannerVariant !== DEFAULT_SDK_CONFIG.bannerVariant) attrs.push(`  data-banner-variant="${cfg.bannerVariant}"`)
      if (cfg.bannerPosition !== DEFAULT_SDK_CONFIG.bannerPosition) attrs.push(`  data-banner-position="${cfg.bannerPosition}"`)
    }
    // Same trim-then-default rule as widgetLines: blank means the default icon.
    if (cfg.triggerText.trim() && cfg.triggerText !== DEFAULT_SDK_CONFIG.triggerText) {
      attrs.push(`  data-trigger-text="${escapeHtmlAttr(cfg.triggerText)}"`)
    }
    const accent = parseAccentColour(cfg.accent)
    if (accent) attrs.push(`  data-accent="${accent}"`)
    // Attributes are code: they win over the console's widget settings (ADR 0068).
    const pinNote =
      attrs.length > required
        ? `\n<!-- These data-* settings win over the console. Delete one to let the console decide it. -->`
        : ''
    return `<!-- Paste into your <head>. No build step, no npm install. -->${pinNote}
<script async
${attrs.join('\n')}
></script>`
  }

  if (fw === 'react') {
    const innerIndent = '      '
    const extras = webExtras(innerIndent)
    const isHeadless = cfg.trigger === 'manual' || cfg.trigger === 'hidden'
    const isAttach = cfg.trigger === 'attach'
    const triggerImport = isHeadless
      ? `\nimport { MushiTrigger } from 'mushi-mushi/react'`
      : isAttach
        ? `\nimport { MushiAttach } from 'mushi-mushi/react'`
        : ''
    const triggerUsage = isHeadless
      ? `
  {/* Open the reporter from your own button — no floating stamp */}
  <MushiTrigger category="bug" className="my-report-btn">
    Report a bug
  </MushiTrigger>`
      : isAttach
        ? `
  {/* Attach the reporter to an existing DOM element */}
  <MushiAttach selector="${cfg.attachToSelector.trim() || '#report-button'}" />`
        : ''
    if (bundler === 'next') {
      // Snippet text, not env reads: the source path is built from parts so
      // the env-source-parity scan does not take it for a console env var.
      // Same two files as apps/docs/content/quickstart/react.mdx: the
      // provider uses React context, so it lives in a client component.
      const read = (name: string) => `${['process', 'env'].join('.')}.NEXT_PUBLIC_MUSHI_${name}!`
      return `// .env.local (keep it out of git):
// NEXT_PUBLIC_MUSHI_PROJECT_ID=${projectId}
// NEXT_PUBLIC_MUSHI_API_KEY=${key}${own ? `\n// NEXT_PUBLIC_MUSHI_API_ENDPOINT=${own}` : ''}

// app/providers.tsx
'use client'
import { MushiProvider } from 'mushi-mushi/react'${triggerImport}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MushiProvider config={{
      projectId: ${read('PROJECT_ID')},
      apiKey: ${read('API_KEY')},
${extras}    }}>${triggerUsage}
      {children}
    </MushiProvider>
  )
}

// app/layout.tsx: wrap the page in it
// import { Providers } from './providers'
// <body><Providers>{children}</Providers></body>`
    }
    if (bundler === 'vite') {
      const read = (name: string) => `${['import', 'meta', 'env'].join('.')}.VITE_MUSHI_${name}`
      return `// .env.local (keep it out of git):
// VITE_MUSHI_PROJECT_ID=${projectId}
// VITE_MUSHI_API_KEY=${key}${own ? `\n// VITE_MUSHI_API_ENDPOINT=${own}` : ''}
import { MushiProvider } from 'mushi-mushi/react'${triggerImport}

function App() {
  return (
    <MushiProvider config={{
      projectId: ${read('PROJECT_ID')},
      apiKey: ${read('API_KEY')},
${extras}    }}>${triggerUsage}
      <YourApp />
    </MushiProvider>
  )
}`
    }
    return `import { MushiProvider } from 'mushi-mushi/react'${triggerImport}

function App() {
  return (
    <MushiProvider config={{
      projectId: '${projectId}',
      apiKey: '${key}',
${ownLine('      ')}${extras}    }}>${triggerUsage}
      <YourApp />
    </MushiProvider>
  )
}`
  }

  // Vanilla — single Mushi.init() call carries the entire config.
  if (fw === 'vanilla') {
    const extras = webExtras('  ')
    return `import { Mushi } from 'mushi-mushi'

Mushi.init({
  projectId: '${projectId}',
  apiKey: '${key}',
${ownLine('  ')}${extras}})`
  }

  /* Vue / Svelte — TWO init calls, both required.
   *
   *   1. The framework adapter (MushiPlugin / initMushi) only wires up the
   *      composables + framework-level error handler. Its config interface is
   *      narrow: { projectId, apiKey, endpoint? } — anything else is silently
   *      dropped. See packages/vue/src/index.ts:14 and packages/svelte/src/index.ts:12.
   *
   *   2. The actual visual bug-capture widget (the floating trigger button +
   *      submission modal + console/network capture) lives in
   *      the root `mushi-mushi` export and is mounted by Mushi.init(). The Vue and Svelte
   *      adapters explicitly DO NOT mount any UI — packages/vue/src/index.ts:87
   *      says so out loud.
   *
   *  Earlier versions of these snippets passed widget/capture to the adapter
   *  and forgot Mushi.init() entirely, so users got no widget at all and
   *  every configurator setting was silently dropped. Don't regress this:
   *  always emit both calls, and route widget/capture through Mushi.init().
   *
   *  We always emit the long form (even for default config) because hiding
   *  the second import behind a "you only see it sometimes" code path is the
   *  exact thing that caused the original bug. Better to be a few lines
   *  longer and unambiguous. */
  const innerIndent = '  '
  const widget = lock ? widgetLines(cfg, innerIndent) : ''
  const capture = lock ? captureLines(cfg.capture, innerIndent) : ''
  const hasExtras = widget.length > 0 || capture.length > 0
  const extras = `${widget}${capture}`

  // Build the Mushi.init(...) body. Spread the credentials so it's obvious
  // both calls share the same projectId/apiKey, then layer on any tweaks.
  const mushiInitBody = hasExtras
    ? `{
  ...credentials,
${extras}}`
    : `credentials`

  if (fw === 'vue') {
    return `import { MushiPlugin } from 'mushi-mushi/vue'
import { Mushi } from 'mushi-mushi'

const credentials = { projectId: '${projectId}', apiKey: '${key}'${own ? `, apiEndpoint: '${own}'` : ''} }

// Vue plugin: provides useMushi() composable + global Vue errorHandler.
app.use(MushiPlugin, credentials)

// The mushi-mushi root export mounts the visual bug-capture widget (floating button + modal).
// ${lock ? "All widget/capture options go here — the Vue plugin doesn't render UI." : LOOK_FROM_CONSOLE_NOTE}
Mushi.init(${mushiInitBody})`
  }

  if (fw === 'svelte') {
    return `import { initMushi } from 'mushi-mushi/svelte'
import { Mushi } from 'mushi-mushi'

const credentials = { projectId: '${projectId}', apiKey: '${key}'${own ? `, apiEndpoint: '${own}'` : ''} }

// Svelte adapter: getMushi() / createMushiErrorHandler() for SvelteKit.
initMushi(credentials)

// The mushi-mushi root export mounts the visual bug-capture widget (floating button + modal).
// ${lock ? "All widget/capture options go here — the Svelte adapter doesn't render UI." : LOOK_FROM_CONSOLE_NOTE}
Mushi.init(${mushiInitBody})`
  }

  /* ── Mobile / hybrid ─────────────────────────────────────────────────
   * React Native, Expo (bare or managed-with-dev-client), and Capacitor
   * ship through dedicated native runtimes. They use a different config
   * shape than the web SDK — `widget.trigger` accepts the same `'shake'`
   * vocabulary but the rest of the config lives under `widget` / `capture`
   * in RN/Expo and under top-level keys (`triggerMode`, `captureScreenshot`)
   * in Capacitor.
   *
   * We surface ONLY the options the configurator's `native` block exposes
   * (trigger mode, min description length) plus the `console`/`network`
   * capture toggles where they map cleanly. Screenshot/elementSelector are
   * silently ignored on mobile because the RN package doesn't yet ship a
   * native screenshot path (tracked in the migration guide). */

  if (fw === 'react-native' || fw === 'expo') {
    /* `MushiRNConfig.widget.trigger` accepts 'shake' | 'button' | 'both' |
     * 'manual' | 'auto' | 'edge-tab' | 'hidden' | 'attach' — but NOT 'none'.
     * The web SDK canonicalises the same way in
     * packages/web/src/mushi.ts:mergeRuntimeConfig (`nativeTrigger ===
     * 'none' → widget.trigger = 'manual'`). Mirror that here so a user who
     * picks "none" in the configurator gets a snippet that actually
     * type-checks against @mushi-mushi/react-native instead of one TS
     * silently rejects. */
    const trigger = cfg.native.triggerMode === 'none' ? 'manual' : cfg.native.triggerMode
    const widgetExtras: string[] = []
    if (trigger !== 'both') widgetExtras.push(`        trigger: '${trigger}',`)

    const captureExtras: string[] = []
    if (!cfg.capture.console) captureExtras.push(`        console: false,`)
    if (!cfg.capture.network) captureExtras.push(`        network: false,`)

    const blocks: string[] = []
    if (widgetExtras.length > 0) {
      blocks.push(`      widget: {\n${widgetExtras.join('\n')}\n      },`)
    }
    if (captureExtras.length > 0) {
      blocks.push(`      capture: {\n${captureExtras.join('\n')}\n      },`)
    }
    const configProp = blocks.length > 0 ? `\n      config={{\n${blocks.join('\n')}\n      }}` : ''

    const { header, props } = mobileProviderProps(env, projectId, key, configProp, own)

    const expoNote =
      fw === 'expo'
        ? `// Expo: works on bare workflow OR managed with a dev client.
// 'shake' trigger uses expo-sensors (already added via 'npx expo install').

`
        : `// React Native CLI: 'shake' trigger needs expo-sensors:
//   npx install-expo-modules@latest && npm install expo-sensors

`

    return `${expoNote}${header}

export default function App() {
  return (
    <MushiProvider
${props}
    >
      <YourApp />
    </MushiProvider>
  )
}`
  }

  // ── Server-side frameworks ──────────────────────────────────────────────
  // These use mushi-mushi/node rather than the browser SDK. There is no
  // widget / screenshot / elementSelector — just error capture and
  // breadcrumbs via the MushiNodeClient. The SdkInstallCard hides the
  // widget preview and configurator for these frameworks.
  //
  // The snippet follows the two-step pattern all server integrations need:
  //   ❶ Create + configure a singleton MushiNodeClient (typically in an
  //     instrumentation file pre-loaded via `node --import` or at the top
  //     of the server entry).
  //   ❷ Wire the framework-specific error hook so 5xx errors are captured
  //     automatically without the developer having to sprinkle try/catch.

  if (fw === 'node') {
    return `// ❶ src/instrument.ts — load first: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'

export const mushi = new MushiNodeClient({
  projectId: '${projectId}',
  apiKey: '${key}',
${ownLine('  ')}  environment: process.env.NODE_ENV ?? 'production',
})

// Capture unhandledRejection + uncaughtException as Mushi Mushi reports.
// Node's process-terminating crash behaviour is NOT overridden — you
// still get the crash, Mushi Mushi just also fires a report before it happens.
attachUnhandledHook({ client: mushi })`
  }

  if (fw === 'express') {
    return `// ❶ src/instrument.ts — load first: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'

export const mushi = new MushiNodeClient({
  projectId: '${projectId}',
  apiKey: '${key}',
${ownLine('  ')}  environment: process.env.NODE_ENV ?? 'production',
})

attachUnhandledHook({ client: mushi })

// ❷ In your Express app — mount AFTER all routes:
import { mushiExpressErrorHandler } from 'mushi-mushi/node/express'
import type { Express } from 'express'

export function attachMushi(app: Express) {
  // Runs after Sentry (or any other error middleware). Captures 5xx by
  // default; pass a custom \`shouldReport\` to tune the filter.
  app.use(mushiExpressErrorHandler({ client: mushi }))
}`
  }

  if (fw === 'fastify') {
    return `// ❶ src/instrument.ts — load first: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'

export const mushi = new MushiNodeClient({
  projectId: '${projectId}',
  apiKey: '${key}',
${ownLine('  ')}  environment: process.env.NODE_ENV ?? 'production',
})

attachUnhandledHook({ client: mushi })

// ❷ In your Fastify bootstrap:
import { mushiFastifyPlugin } from 'mushi-mushi/node/fastify'
import Fastify from 'fastify'

const app = Fastify()

// Registers an onError lifecycle hook — coexists with setErrorHandler.
mushiFastifyPlugin(app, { client: mushi })`
  }

  if (fw === 'hono') {
    return `// ❶ src/instrument.ts — load first: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'

export const mushi = new MushiNodeClient({
  projectId: '${projectId}',
  apiKey: '${key}',
${ownLine('  ')}  environment: process.env.NODE_ENV ?? 'production',
})

attachUnhandledHook({ client: mushi })

// ❷ In your Hono app:
import { Hono } from 'hono'
import { mushiHonoErrorHandler } from 'mushi-mushi/node/hono'

const app = new Hono()

// Wrap your own onError handler — Mushi Mushi runs first, then calls yours.
app.onError(
  mushiHonoErrorHandler({ client: mushi }, (err, c) =>
    c.text('Internal Server Error', 500),
  ),
)`
  }

  // capacitor
  /* `MushiTriggerMode = 'shake' | 'button' | 'both' | 'none'` (see
   * packages/capacitor/src/definitions.ts) — 'none' IS a valid value and
   * means "don't auto-trigger anything". The plugin's runtime default is
   * 'shake', so we omit the line for 'shake' (implicit default) but emit
   * every other value explicitly — including 'none'. The previous version
   * coerced 'none' → null and then dropped the line, which silently flipped
   * the user's "no auto-trigger" choice into shake-to-report at runtime. */
  const triggerMode = cfg.native.triggerMode
  const capScreenshot = cfg.capture.screenshot !== 'off'
  const capLines: string[] = [
    `  projectId: '${projectId}',`,
    `  apiKey: '${key}',`,
  ]
  // The plugin calls it `endpoint`.
  if (own) capLines.push(`  endpoint: '${own}',`)
  if (triggerMode !== 'shake') capLines.push(`  triggerMode: '${triggerMode}',`)
  if (!capScreenshot) capLines.push(`  captureScreenshot: false,`)
  if (cfg.native.minDescriptionLength !== DEFAULT_SDK_CONFIG.native.minDescriptionLength) {
    capLines.push(`  minDescriptionLength: ${cfg.native.minDescriptionLength},`)
  }

  return `// In your Capacitor app's bootstrap (e.g. src/main.ts).
// After install, run:  npx cap sync
import { Mushi } from '@mushi-mushi/capacitor'

await Mushi.configure({
${capLines.join('\n')}
})`
}
