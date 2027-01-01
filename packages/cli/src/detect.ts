// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/cli/src/detect.ts
 * PURPOSE: Pure detection helpers for framework, package manager, and project state.
 *          Kept side-effect-free so the wizard remains unit-testable.
 */

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { isOwnServer } from './endpoint.js'

export type FrameworkId =
  | 'next'
  | 'react'
  | 'cra'
  | 'remix'
  | 'astro'
  | 'solid'
  | 'vue'
  | 'nuxt'
  | 'svelte'
  | 'sveltekit'
  | 'angular'
  | 'expo'
  | 'react-native'
  | 'capacitor'
  | 'express'
  | 'fastify'
  | 'hono'
  | 'node'
  | 'vanilla'

export interface Framework {
  id: FrameworkId
  label: string
  /** What the wizard installs: `mushi-mushi`, or the scoped native package (React Native, Capacitor). */
  packageName: string
  /** Where the snippet imports from, e.g. `mushi-mushi/react`. */
  importPath: string
  needsWebPackage: boolean
  /**
   * The code to add. With `ownServer`, also the address of that server, where
   * the SDK does not read it from the env file by itself. The browser SDK does,
   * for the names in core's `resolveEnvConfig`: that is Next.js and the VITE_ ones.
   */
  snippet: (ownServer?: boolean) => string
}

export interface PackageJson {
  name?: string
  version?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  scripts?: Record<string, string>
  bin?: string | Record<string, string>
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export const FRAMEWORK_IDS: ReadonlyArray<FrameworkId> = [
  'next',
  'react',
  'cra',
  'remix',
  'astro',
  'solid',
  'vue',
  'nuxt',
  'svelte',
  'sveltekit',
  'angular',
  'expo',
  'react-native',
  'capacitor',
  'express',
  'fastify',
  'hono',
  'node',
  'vanilla',
]

export function isFrameworkId(value: unknown): value is FrameworkId {
  return typeof value === 'string' && (FRAMEWORK_IDS as ReadonlyArray<string>).includes(value)
}

export const FRAMEWORKS: Record<FrameworkId, Framework> = {
  next: {
    id: 'next',
    label: 'Next.js',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/react',
    needsWebPackage: false,
    // This file alone shows no button: the second edit is nextLayoutStep (sdk-use.ts).
    snippet: () => `// app/providers.tsx (src/app/providers.tsx when your app folder is in src)
'use client'
import { MushiProvider } from 'mushi-mushi/react'

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MushiProvider config={{
      projectId: process.env.NEXT_PUBLIC_MUSHI_PROJECT_ID!,
      apiKey: process.env.NEXT_PUBLIC_MUSHI_API_KEY!,
    }}>
      {children}
    </MushiProvider>
  )
}`,
  },
  react: {
    id: 'react',
    label: 'React',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/react',
    needsWebPackage: false,
    snippet: () => `// src/main.tsx
import { MushiProvider } from 'mushi-mushi/react'

createRoot(document.getElementById('root')!).render(
  <MushiProvider config={{
    projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
    apiKey: import.meta.env.VITE_MUSHI_API_KEY,
  }}>
    <App />
  </MushiProvider>
)`,
  },
  cra: {
    id: 'cra',
    label: 'Create React App',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/react',
    needsWebPackage: false,
    // CRA inlines only REACT_APP_*-prefixed vars into process.env at build time.
    snippet: (ownServer) => `// src/index.tsx
import { MushiProvider } from 'mushi-mushi/react'

root.render(
  <MushiProvider config={{
    projectId: process.env.REACT_APP_MUSHI_PROJECT_ID,
    apiKey: process.env.REACT_APP_MUSHI_API_KEY,${ownServer ? `\n    apiEndpoint: process.env.REACT_APP_MUSHI_API_ENDPOINT,` : ''}
  }}>
    <App />
  </MushiProvider>
)`,
  },
  remix: {
    id: 'remix',
    label: 'Remix',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/react',
    needsWebPackage: false,
    // Remix doesn't inline client env. Expose public values at runtime via the
    // root loader + window.ENV (works on both the classic compiler and Vite).
    snippet: (ownServer) => `// app/root.tsx
import { MushiProvider } from 'mushi-mushi/react'
import { useLoaderData } from '@remix-run/react'

export async function loader() {
  return { ENV: {
    MUSHI_PROJECT_ID: process.env.MUSHI_PROJECT_ID,
    MUSHI_API_KEY: process.env.MUSHI_API_KEY,${ownServer ? `\n    MUSHI_API_ENDPOINT: process.env.MUSHI_API_ENDPOINT,` : ''}
  } }
}

export default function App() {
  const { ENV } = useLoaderData<typeof loader>()
  return (
    <html>
      <body>
        <MushiProvider config={{ projectId: ENV.MUSHI_PROJECT_ID, ${ownServer ? 'apiEndpoint: ENV.MUSHI_API_ENDPOINT, ' : ''}apiKey: ENV.MUSHI_API_KEY }}>
          <Outlet />
        </MushiProvider>
        <Scripts />
      </body>
    </html>
  )
}`,
  },
  astro: {
    id: 'astro',
    label: 'Astro',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi',
    needsWebPackage: false,
    // Astro exposes only PUBLIC_*-prefixed vars to client code (Vite-based).
    snippet: (ownServer) => `---
// src/layouts/Layout.astro (add this <script> once, e.g. in your base layout)
---
<script>
  import { Mushi } from 'mushi-mushi'
  Mushi.init({
    projectId: import.meta.env.PUBLIC_MUSHI_PROJECT_ID,
    apiKey: import.meta.env.PUBLIC_MUSHI_API_KEY,${ownServer ? `\n    apiEndpoint: import.meta.env.PUBLIC_MUSHI_API_ENDPOINT,` : ''}
  })
</script>`,
  },
  solid: {
    id: 'solid',
    label: 'Solid',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi',
    needsWebPackage: false,
    // Solid / SolidStart are Vite-based → VITE_*-prefixed client env.
    snippet: () => `// src/index.tsx (or src/app.tsx for SolidStart)
import { onMount } from 'solid-js'
import { Mushi } from 'mushi-mushi'

onMount(() => {
  Mushi.init({
    projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
    apiKey: import.meta.env.VITE_MUSHI_API_KEY,
  })
})`,
  },
  vue: {
    id: 'vue',
    label: 'Vue 3',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/vue',
    needsWebPackage: false,
    snippet: () => `// src/main.ts
import { MushiPlugin } from 'mushi-mushi/vue'

app.use(MushiPlugin, {
  projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
  apiKey: import.meta.env.VITE_MUSHI_API_KEY,
})`,
  },
  nuxt: {
    id: 'nuxt',
    label: 'Nuxt',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/vue',
    needsWebPackage: false,
    snippet: (ownServer) => `// plugins/mushi.client.ts
import { MushiPlugin } from 'mushi-mushi/vue'

export default defineNuxtPlugin((nuxtApp) => {
  const config = useRuntimeConfig().public
  nuxtApp.vueApp.use(MushiPlugin, {
    projectId: config.mushiProjectId,
    apiKey: config.mushiApiKey,${ownServer ? `\n    apiEndpoint: config.mushiApiEndpoint,` : ''}
  })
})

// nuxt.config.ts: add these ${ownServer ? 'three' : 'two'} names. NUXT_PUBLIC_MUSHI_PROJECT_ID${ownServer ? ',' : ' and'}
// NUXT_PUBLIC_MUSHI_API_KEY${ownServer ? ' and NUXT_PUBLIC_MUSHI_API_ENDPOINT' : ''} from .env fill them.
//   runtimeConfig: { public: { mushiProjectId: '', mushiApiKey: ''${ownServer ? ", mushiApiEndpoint: ''" : ''} } },`,
  },
  svelte: {
    id: 'svelte',
    label: 'Svelte',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/svelte',
    needsWebPackage: false,
    snippet: () => `// src/main.ts
import { initMushi } from 'mushi-mushi/svelte'

initMushi({
  projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
  apiKey: import.meta.env.VITE_MUSHI_API_KEY,
})`,
  },
  sveltekit: {
    id: 'sveltekit',
    label: 'SvelteKit',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/svelte',
    needsWebPackage: false,
    snippet: () => `// src/routes/+layout.svelte
<script>
  import { onMount } from 'svelte'

  onMount(async () => {
    const { initMushi } = await import('mushi-mushi/svelte')
    initMushi({
      projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
      apiKey: import.meta.env.VITE_MUSHI_API_KEY,
    })
  })
</script>`,
  },
  angular: {
    id: 'angular',
    label: 'Angular',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/angular',
    needsWebPackage: false,
    // No import.meta.env in an Angular CLI app: the values come from the file in angular-settings.ts.
    snippet: () => `// src/app/app.config.ts
import { type ApplicationConfig } from '@angular/core'
import { provideMushi } from 'mushi-mushi/angular'
import { mushi } from '../environments/mushi'

export const appConfig: ApplicationConfig = {
  providers: [
    provideMushi({
      ...mushi,
    }),
  ],
}`,
  },
  expo: {
    id: 'expo',
    label: 'Expo',
    packageName: '@mushi-mushi/react-native',
    importPath: '@mushi-mushi/react-native',
    needsWebPackage: false,
    snippet: (ownServer) => expoSnippet(null, ownServer),
  },
  'react-native': {
    id: 'react-native',
    label: 'React Native',
    packageName: '@mushi-mushi/react-native',
    importPath: '@mushi-mushi/react-native',
    needsWebPackage: false,
    snippet: (ownServer) => `// App.tsx
import { MushiProvider } from '@mushi-mushi/react-native'

export default function App() {
  return (
    <MushiProvider
      projectId={process.env.MUSHI_PROJECT_ID!}
      apiKey={process.env.MUSHI_API_KEY!}${ownServer ? `\n      apiEndpoint={process.env.MUSHI_API_ENDPOINT}` : ''}
    >
      <YourApp />
    </MushiProvider>
  )
}`,
  },
  capacitor: {
    id: 'capacitor',
    label: 'Capacitor (Ionic)',
    packageName: '@mushi-mushi/capacitor',
    importPath: '@mushi-mushi/capacitor',
    needsWebPackage: false,
    /* The Capacitor plugin's public API is `Mushi.configure(...)`, not
     * `Mushi.init(...)` — see packages/capacitor/src/definitions.ts. We
     * shipped the wrong call here for two releases and users got a runtime
     * `TypeError: Mushi.init is not a function`. The accompanying admin
     * console snippet (apps/admin/src/lib/sdkSnippets.ts) emits the same
     * `Mushi.configure(...)` shape; both are pinned by tests. */
    snippet: (ownServer) => `// src/main.ts — after install, run \`npx cap sync\`
import { Mushi } from '@mushi-mushi/capacitor'

await Mushi.configure({
  projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
  apiKey: import.meta.env.VITE_MUSHI_API_KEY,${ownServer ? `\n  endpoint: import.meta.env.VITE_MUSHI_API_ENDPOINT,` : ''}
})`,
  },
  express: {
    id: 'express',
    label: 'Express',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/node',
    needsWebPackage: false,
    snippet: (ownServer) => `// src/instrument.ts — load with: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'
import { mushiExpressErrorHandler } from 'mushi-mushi/node/express'
import type { Express } from 'express'

export const mushi = new MushiNodeClient({
  projectId: process.env.MUSHI_PROJECT_ID!,
  apiKey: process.env.MUSHI_API_KEY!,${ownServer ? `\n  apiEndpoint: process.env.MUSHI_API_ENDPOINT,` : ''}
  environment: process.env.NODE_ENV ?? 'production',
})
attachUnhandledHook({ client: mushi })

export function attachMushi(app: Express) {
  app.use(mushiExpressErrorHandler({ client: mushi }))
}`,
  },
  fastify: {
    id: 'fastify',
    label: 'Fastify',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/node',
    needsWebPackage: false,
    snippet: (ownServer) => `// src/instrument.ts — load with: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'
import { mushiFastifyPlugin } from 'mushi-mushi/node/fastify'
import Fastify from 'fastify'

export const mushi = new MushiNodeClient({
  projectId: process.env.MUSHI_PROJECT_ID!,
  apiKey: process.env.MUSHI_API_KEY!,${ownServer ? `\n  apiEndpoint: process.env.MUSHI_API_ENDPOINT,` : ''}
  environment: process.env.NODE_ENV ?? 'production',
})
attachUnhandledHook({ client: mushi })

const app = Fastify()
mushiFastifyPlugin(app, { client: mushi })`,
  },
  hono: {
    id: 'hono',
    label: 'Hono',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/node',
    needsWebPackage: false,
    snippet: (ownServer) => `// src/instrument.ts — load with: node --import ./dist/instrument.js
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'
import { mushiHonoErrorHandler } from 'mushi-mushi/node/hono'
import { Hono } from 'hono'

export const mushi = new MushiNodeClient({
  projectId: process.env.MUSHI_PROJECT_ID!,
  apiKey: process.env.MUSHI_API_KEY!,${ownServer ? `\n  apiEndpoint: process.env.MUSHI_API_ENDPOINT,` : ''}
  environment: process.env.NODE_ENV ?? 'production',
})
attachUnhandledHook({ client: mushi })

const app = new Hono()
app.onError(
  mushiHonoErrorHandler({ client: mushi }, (err, c) =>
    c.text('Internal Server Error', 500),
  ),
)`,
  },
  node: {
    id: 'node',
    label: 'Node.js (no web framework)',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi/node',
    needsWebPackage: false,
    // Plain JavaScript: a plain Node project may have no TypeScript build.
    snippet: (ownServer) => `// src/instrument.mjs — load with: node --env-file=.env --import ./src/instrument.mjs <your start file>
import { MushiNodeClient, attachUnhandledHook } from 'mushi-mushi/node'

export const mushi = new MushiNodeClient({
  projectId: process.env.MUSHI_PROJECT_ID,
  apiKey: process.env.MUSHI_API_KEY,${ownServer ? `\n  apiEndpoint: process.env.MUSHI_API_ENDPOINT,` : ''}
  environment: process.env.NODE_ENV ?? 'production',
})
attachUnhandledHook({ client: mushi })`,
  },
  vanilla: {
    id: 'vanilla',
    label: 'Vanilla JS / unknown',
    packageName: 'mushi-mushi',
    importPath: 'mushi-mushi',
    needsWebPackage: false,
    snippet: () => `// Anywhere in your client bundle
import { Mushi } from 'mushi-mushi'

Mushi.init({
  projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
  apiKey: import.meta.env.VITE_MUSHI_API_KEY,
})`,
  },
}

/** The umbrella npm name. `npm install mushi-mushi`, then import from `mushi-mushi/<framework>`. */
const UMBRELLA_PACKAGE = 'mushi-mushi'

/**
 * True for a dependency name that is a Mushi Mushi package: the `mushi-mushi`
 * umbrella or any scoped `@mushi-mushi/*` package (older installs keep working).
 */
export function isMushiSdkPackage(name: string): boolean {
  return name === UMBRELLA_PACKAGE || name.startsWith('@mushi-mushi/')
}

/**
 * The provider for an Expo app. With Expo Router (`layout` is its root layout
 * file) there is no App.tsx that runs: the screens start in that layout.
 */
function expoSnippet(layout: string | null, ownServer?: boolean): string {
  return `// ${layout ? `${layout} (keep what it returns now, inside MushiProvider)` : 'App.tsx'}
import { MushiProvider } from '@mushi-mushi/react-native'${layout ? `\nimport { Stack } from 'expo-router'` : ''}

export default function ${layout ? 'RootLayout' : 'App'}() {
  return (
    <MushiProvider
      projectId={process.env.EXPO_PUBLIC_MUSHI_PROJECT_ID!}
      apiKey={process.env.EXPO_PUBLIC_MUSHI_API_KEY!}${ownServer ? `\n      apiEndpoint={process.env.EXPO_PUBLIC_MUSHI_API_ENDPOINT}` : ''}
    >
      ${layout ? '<Stack />' : '<YourApp />'}
    </MushiProvider>
  )
}`
}

/** The Expo entry for this app: its root layout when it uses Expo Router, App.tsx otherwise. */
function expoFor(cwd: string, deps: ReadonlySet<string>): Framework {
  if (!deps.has('expo-router')) return FRAMEWORKS.expo
  // Expo Router takes `src/app` when there is no `app` at the root.
  const dir = !existsSync(join(cwd, 'app')) && existsSync(join(cwd, 'src', 'app')) ? 'src/app' : 'app'
  const ext = ['tsx', 'jsx', 'js', 'ts'].find((x) => existsSync(join(cwd, dir, `_layout.${x}`))) ?? 'tsx'
  return { ...FRAMEWORKS.expo, snippet: (ownServer) => expoSnippet(`${dir}/_layout.${ext}`, ownServer) }
}

/**
 * True for `mushi-mushi` pinned below 1.0. Before ADR 0060 that package was
 * only the `npx mushi-mushi` setup command; the SDK ships in it from 1.x. A
 * project that keeps `mushi-mushi@^0.8` to run the wizard has no SDK from it,
 * and moving it to 1.x would add the whole SDK, so neither `mushi upgrade` nor
 * `mushi doctor` treats it as one. Mirrors the server's isUmbrellaLauncherOnly.
 */
export function isLauncherOnly(name: string, spec: string | undefined): boolean {
  if (name !== UMBRELLA_PACKAGE || !spec) return false
  const m = /^[\^~>=<\sv]*(\d+)\./.exec(spec)
  return m ? Number(m[1]) === 0 : false
}

export function readPackageJson(cwd: string): PackageJson | null {
  const path = join(cwd, 'package.json')
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as PackageJson
  } catch {
    return null
  }
}

export function detectFramework(cwd: string, pkg: PackageJson | null): Framework {
  const deps = collectDeps(pkg)

  if (deps.has('next')) return FRAMEWORKS.next
  if (deps.has('nuxt')) return FRAMEWORKS.nuxt
  if (deps.has('@sveltejs/kit')) return FRAMEWORKS.sveltekit
  if (deps.has('@angular/core')) return FRAMEWORKS.angular
  if (deps.has('expo')) return expoFor(cwd, deps)
  if (deps.has('react-native')) return FRAMEWORKS['react-native']
  // Meta-frameworks that bundle React/Vue/Solid islands — detect before the
  // bare react/vue/solid deps they ship with.
  if (deps.has('@remix-run/react') || deps.has('@remix-run/node') || deps.has('@remix-run/serve')) {
    return FRAMEWORKS.remix
  }
  if (deps.has('astro')) return FRAMEWORKS.astro
  if (deps.has('@solidjs/start') || deps.has('solid-js')) return FRAMEWORKS.solid
  if (deps.has('@capacitor/core') && deps.has('react')) return FRAMEWORKS.react
  if (deps.has('@capacitor/core')) return FRAMEWORKS.capacitor
  if (deps.has('svelte')) return FRAMEWORKS.svelte
  if (deps.has('vue')) return FRAMEWORKS.vue
  // Create React App ships React + react-scripts and needs the REACT_APP_
  // env prefix — detect before plain react (which assumes a Vite bundler).
  if (deps.has('react-scripts')) return FRAMEWORKS.cra
  if (deps.has('react')) return FRAMEWORKS.react
  // Server-side frameworks — detected after client frameworks so a Next.js
  // app that incidentally has `express` in devDependencies (for testing) is
  // not mis-classified as an Express project.
  if (deps.has('express')) return FRAMEWORKS.express
  if (deps.has('fastify')) return FRAMEWORKS.fastify
  if (deps.has('hono') || deps.has('@hono/hono')) return FRAMEWORKS.hono

  if (existsSync(join(cwd, 'next.config.js')) || existsSync(join(cwd, 'next.config.ts'))) {
    return FRAMEWORKS.next
  }
  if (existsSync(join(cwd, 'nuxt.config.ts')) || existsSync(join(cwd, 'nuxt.config.js'))) {
    return FRAMEWORKS.nuxt
  }
  if (existsSync(join(cwd, 'svelte.config.js'))) return FRAMEWORKS.svelte
  if (existsSync(join(cwd, 'angular.json'))) return FRAMEWORKS.angular
  if (existsSync(join(cwd, 'remix.config.js')) || existsSync(join(cwd, 'remix.config.ts'))) {
    return FRAMEWORKS.remix
  }
  if (existsSync(join(cwd, 'astro.config.mjs')) || existsSync(join(cwd, 'astro.config.ts')) || existsSync(join(cwd, 'astro.config.js'))) {
    return FRAMEWORKS.astro
  }

  // Last: anything that could be a browser app has had its chance above.
  if (isPlainNodeProject(cwd, pkg, deps)) return FRAMEWORKS.node

  return FRAMEWORKS.vanilla
}

/** A bundler or a page means the code runs in a browser, whatever the scripts say. */
const BROWSER_BUILD_DEPS = ['vite', 'webpack', 'webpack-dev-server', 'parcel', '@rspack/core', '@rsbuild/core']
const HTML_PAGES = ['index.html', 'src/index.html', 'public/index.html']
/** Server frameworks with no snippet of their own. */
const NODE_SERVER_DEPS = ['koa', '@nestjs/core', '@hapi/hapi', '@mushi-mushi/node']
const RUN_SCRIPTS = ['start', 'dev', 'serve', 'server']
/** `node`, `tsx`, `ts-node` or `nodemon` as the command of a script, env vars in front allowed. */
const NODE_COMMAND = /(?:^|&&|;)\s*(?:cross-env\s+)?(?:\w+=\S*\s+)*(?:node|tsx|ts-node|nodemon)\s/

/**
 * A project that runs in Node and nowhere else: it starts with a Node command,
 * is a command-line tool (`bin`), or uses a server framework. Without one of
 * those signs it stays "vanilla", as before.
 */
function isPlainNodeProject(cwd: string, pkg: PackageJson | null, deps: Set<string>): boolean {
  if (!pkg) return false
  if (BROWSER_BUILD_DEPS.some((d) => deps.has(d))) return false
  if (HTML_PAGES.some((f) => existsSync(join(cwd, f)))) return false
  return (
    Boolean(pkg.bin) ||
    NODE_SERVER_DEPS.some((d) => deps.has(d)) ||
    RUN_SCRIPTS.some((name) => NODE_COMMAND.test(pkg.scripts?.[name] ?? ''))
  )
}

export function detectPackageManager(cwd: string): PackageManager {
  if (existsSync(join(cwd, 'bun.lockb')) || existsSync(join(cwd, 'bun.lock'))) return 'bun'
  if (existsSync(join(cwd, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(cwd, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(cwd, 'package-lock.json'))) return 'npm'

  const userAgent = process.env.npm_config_user_agent ?? ''
  if (userAgent.startsWith('bun')) return 'bun'
  if (userAgent.startsWith('pnpm')) return 'pnpm'
  if (userAgent.startsWith('yarn')) return 'yarn'

  return 'npm'
}

export function installCommand(pm: PackageManager, packages: string[]): string {
  const verb = pm === 'npm' ? 'install' : 'add'
  return `${pm} ${verb} ${packages.join(' ')}`
}

const SERVER_FRAMEWORK_IDS: ReadonlySet<FrameworkId> = new Set(['express', 'fastify', 'hono', 'node'])

export function isServerFramework(id: FrameworkId): boolean {
  return SERVER_FRAMEWORK_IDS.has(id)
}

const ENV_FILES = ['.env.local', '.env'] as const

/**
 * The env file the app reads. Browser frameworks load `.env.local`. Node loads
 * nothing by itself: the file is the one a script names (`node --env-file=.env`),
 * and otherwise `.env`, which dotenv reads. An existing file wins over a new one.
 */
export function envFileFor(cwd: string, framework: Framework, pkg: PackageJson | null = readPackageJson(cwd)): string {
  if (isServerFramework(framework.id)) {
    for (const script of Object.values(pkg?.scripts ?? {})) {
      const named = /--env-file(?:-if-exists)?[= ](?:\.\/)?(\.env(?:\.local)?)(?=\s|$)/.exec(script)?.[1]
      if (named) return named
    }
    return ['.env', '.env.local'].find((f) => existsSync(join(cwd, f))) ?? '.env'
  }
  return ENV_FILES.find((f) => existsSync(join(cwd, f))) ?? ENV_FILES[0]
}

export function envVarsToWrite(
  apiKey: string,
  projectId: string,
  framework: Framework,
  endpoint?: string,
): string {
  const endpointLine = isOwnServer(endpoint) ? `MUSHI_API_ENDPOINT=${endpoint}` : null

  // Server frameworks don't bundle env at build time — use bare names with
  // no VITE_ / NEXT_PUBLIC_ prefix so they work in dotenv or cloud secret
  // managers directly.
  if (SERVER_FRAMEWORK_IDS.has(framework.id)) {
    return [
      `MUSHI_PROJECT_ID=${projectId}`,
      `MUSHI_API_KEY=${apiKey}`,
      endpointLine,
    ].filter(Boolean).join('\n')
  }
  // React Native bare workflow + Remix: bare MUSHI_* names. RN reads them via
  // dotenv/babel; Remix exposes the public values to the client at runtime via
  // the root loader + window.ENV (it does not inline a prefixed build-time var).
  if (framework.id === 'react-native' || framework.id === 'remix') {
    return [
      `MUSHI_PROJECT_ID=${projectId}`,
      `MUSHI_API_KEY=${apiKey}`,
      endpointLine,
    ].filter(Boolean).join('\n')
  }
  // Expo managed workflow: EXPO_PUBLIC_ prefix is required for JS access
  if (framework.id === 'expo') {
    return [
      `EXPO_PUBLIC_MUSHI_PROJECT_ID=${projectId}`,
      `EXPO_PUBLIC_MUSHI_API_KEY=${apiKey}`,
      endpointLine ? `EXPO_PUBLIC_${endpointLine}` : null,
    ].filter(Boolean).join('\n')
  }
  // Build-time inlined client env. CRA only exposes REACT_APP_*; Astro only
  // exposes PUBLIC_* (Vite); Next/Nuxt use their framework prefixes; everything
  // else Vite-based (React, Vue, Svelte(Kit), Capacitor, Solid,
  // vanilla) uses VITE_.
  const prefix =
    framework.id === 'next' ? 'NEXT_PUBLIC_'
    : framework.id === 'nuxt' ? 'NUXT_PUBLIC_'
    : framework.id === 'cra' ? 'REACT_APP_'
    : framework.id === 'astro' ? 'PUBLIC_'
    : 'VITE_'
  return [
    `${prefix}MUSHI_PROJECT_ID=${projectId}`,
    `${prefix}MUSHI_API_KEY=${apiKey}`,
    endpointLine ? `${prefix}${endpointLine}` : null,
  ].filter(Boolean).join('\n')
}

function collectDeps(pkg: PackageJson | null): Set<string> {
  if (!pkg) return new Set()
  return new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ])
}
