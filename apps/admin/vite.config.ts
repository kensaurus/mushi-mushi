import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createDevLogger } from './vite.dev-logger.ts'
import { invalidateWebWorkspaceDep } from './vite-plugin-invalidate-web-dep.ts'

// Base path is environment-driven so the same build works for:
//   - local dev      (VITE_BASE_PATH unset → "/")
//   - self-hosted    (any path the operator wants, e.g. "/admin/")
//   - kensaur.us     (set to "/mushi-mushi/admin/" in .github/workflows/deploy-admin.yml)
// The router basename is `routerBasename(import.meta.env.BASE_URL)` — the
// trailing slash Vite requires is stripped, because React Router renders
// nothing at the slashless URL when the basename keeps it. Auth redirects
// (`lib/auth.tsx`) still read `BASE_URL`.
const basePath = process.env.VITE_BASE_PATH ?? '/'

/** The npm package a module belongs to: '@radix-ui/react-dialog', 'zod'. */
const packageOf = (id: string) => /node_modules[\\/](?!.*node_modules[\\/])((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1]?.replaceAll('\\', '/') ?? ''
/** React itself by its own name: '@xyflow/react' is not React. */
const REACT_PACKAGES = /^(react|react-dom|react-router|react-router-dom|scheduler|use-sync-external-store)$/
/** Dialogs, the command palette and the checks of the server's answers: on every page. */
const START_PACKAGES = /^(zod|cmdk|@radix-ui\/.*|react-remove-scroll(-bar)?|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce|tslib|web-vitals)$/

// Version + build provenance baked into the bundle so the in-app
// sidebar can show the running admin version, the git SHA and the build
// time without a network round-trip.
// Falls back gracefully when the source files or git aren't reachable so
// the build never breaks in odd CI / sandbox environments.
function readPkgVersion(relPath: string): string {
  try {
    const raw = readFileSync(path.resolve(__dirname, relPath), 'utf8')
    return JSON.parse(raw).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}
function readGitSha(): string {
  // Honour CI-injected SHAs first (GitHub Actions sets GITHUB_SHA), then a
  // VITE_RELEASE override (used by Sentry release tagging), and finally fall
  // back to a local `git rev-parse` so dev builds still show "abc1234".
  const fromCi = process.env.GITHUB_SHA ?? process.env.VITE_RELEASE
  if (fromCi) return fromCi.replace(/^[a-z]+@/i, '').slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim()
  } catch {
    return 'dev'
  }
}

// CI sets VITE_RELEASE to "0.1.${COMMIT_COUNT}" (see deploy-admin.yml).
// Prefer that over the static package.json value so the number in the
// sidebar always matches the number visible in version.json and Sentry.
const APP_VERSION = process.env.VITE_RELEASE ?? readPkgVersion('./package.json')
const BUILD_SHA = readGitSha()
// Full ISO instant: the console shows the build to the minute in the viewer's
// own time zone (sidebar stamp, owner 2026-11-19).
const BUILD_TIME = new Date().toISOString()

// Local dev: proxy Supabase Edge Functions through Vite so any dev port (6464,
// 5180, …) avoids browser CORS preflight failures against the cloud API.
const DEV_SUPABASE_TARGET = (
  process.env.VITE_SUPABASE_URL ??
  process.env.VITE_CLOUD_SUPABASE_URL ??
  'https://dxptnwrhwsqckaftyymj.supabase.co'
).replace(/\/+$/, '')

// Sentry sourcemap upload runs only when all three env vars are set. CI sets
// them via GitHub Secrets; local dev leaves them unset so builds stay offline.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN
const sentryOrg = process.env.SENTRY_ORG
const sentryProject = process.env.SENTRY_PROJECT_ADMIN ?? process.env.SENTRY_PROJECT
const sentryRelease = process.env.VITE_RELEASE
const sentryEnabled = Boolean(sentryAuthToken && sentryOrg && sentryProject)

export default defineConfig({
  base: basePath,
  customLogger: createDevLogger(),
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_SHA__: JSON.stringify(BUILD_SHA),
    __BUILD_TIME__: JSON.stringify(BUILD_TIME),
  },
  plugins: [
    react(),
    tailwindcss(),
    invalidateWebWorkspaceDep(),
    // Installable PWA (plan docs/execplans/dead-code-voice-agent-loop.md, C1
    // "PWA" + C5 "Developer Web Push"). `injectManifest` compiles src/sw.ts
    // as-is and only injects the precache list; the SW itself handles the
    // Web Share Target POST, push, and a minimal app-shell cache. The glob is
    // deliberately tiny — the lazy route chunks are never precached, so
    // installing on a phone downloads a few KB, not the whole console.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // Bundled as a classic script so it works everywhere Web Push does
      // (Safari's module-worker support lags the rest).
      injectRegister: false, // registration lives in src/lib/pwaRegister.ts
      // A new worker waits for the page's Reload (src/lib/swUpdate.ts), never an auto reload.
      registerType: 'prompt',
      injectManifest: {
        // The plugin appends the manifest icons + manifest.webmanifest itself.
        globPatterns: ['index.html', 'favicon.svg'],
        rollupFormat: 'iife',
      },
      manifest: {
        id: `${basePath}?source=pwa`,
        name: 'Mushi Mushi',
        short_name: 'Mushi',
        description: 'What needs you in your apps: read why a bug happened, decide on the fix, report by voice.',
        // Home. Phones that installed it before 2026-12-24 may keep the old `voice?source=pwa` (VoicePage).
        start_url: `${basePath}?source=pwa`,
        scope: basePath,
        display: 'standalone',
        // The console opens light: the colour of its header line, as index.html's theme-color (a dark
        // choice changes that one on the open page). It was near-black: a black bar over a white page.
        theme_color: '#f2f4f8',
        background_color: '#f2f4f8',
        lang: 'en',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // The magnifier and ladybug sit inside the 80% safe zone on the
          // vermillion tile, so a maskable crop never cuts the mark (2026-11-17).
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Android Chrome: "Share" an audio file (Google Recorder .m4a, a voice
        // memo) or a screenshot straight into the console. iOS has no share_target:
        // there a picture is chosen in "Report an issue" on Bugs.
        share_target: {
          action: `${basePath}voice/share`,
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            title: 'title',
            text: 'text',
            files: [{ name: 'audio', accept: ['audio/*', '.m4a', '.ogg', '.mp3', '.wav', '.webm'] }, { name: 'picture', accept: ['image/png', 'image/jpeg', 'image/webp'] }],
          },
        },
      },
      // Dev serves no SW unless explicitly asked — the fetch handler would
      // otherwise sit between Vite HMR and the page.
      devOptions: {
        enabled: process.env.VITE_PWA_DEV === '1',
        type: 'classic',
      },
    }),
    ...(sentryEnabled
      ? [
          sentryVitePlugin({
            org: sentryOrg,
            project: sentryProject,
            authToken: sentryAuthToken,
            release: sentryRelease ? { name: sentryRelease } : undefined,
            // Generated maps are uploaded then deleted so the public S3 bucket
            // never serves them — only the upload-side Sentry copy survives.
            // Anchored to this file: the build runs with cwd apps/admin, where
            // a repo-root-relative glob matched nothing and the maps shipped.
            sourcemaps: {
              filesToDeleteAfterUpload: [`${path.resolve(__dirname, 'dist').replace(/\\/g, '/')}/**/*.map`],
            },
            telemetry: false,
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // Force Vite 8 to resolve the workspace @mushi-mushi/web package to the
      // built dist rather than failing static import analysis. The package is
      // always built before starting dev (pnpm --filter @mushi-mushi/web build).
      '@mushi-mushi/web': path.resolve(__dirname, '../../packages/web/dist/index.js'),
      // @mushi-mushi/web lazy-loads rrweb at runtime; stub in admin dev so HMR
      // does not fail when the optional dep is not installed in this app.
      rrweb: path.resolve(__dirname, './src/stubs/rrweb.ts'),
    },
  },
  optimizeDeps: {
    // Pre-bundle workspace packages so Vite doesn't fail when mushi-self.ts
    // does a lazy import('@mushi-mushi/web').
    include: ['@mushi-mushi/web'],
  },
  build: {
    // Required for Sentry to symbolicate stack traces. Maps are deleted from
    // dist after upload (see filesToDeleteAfterUpload above); without an
    // upload there is nothing to symbolicate, so none are emitted. 'hidden'
    // drops the sourceMappingURL comment from the shipped bundles.
    sourcemap: sentryEnabled ? 'hidden' : false,
    rollupOptions: {
      output: {
        // PERF-3 (audit 2026-04-21): every route is already React.lazy()'d,
        // but the "shared vendor" bundle was shipping react + recharts +
        // mapbox + @supabase together as one ~1.4 MB chunk. Split into
        // logical vendor groups so first-paint only needs react+router+
        // supabase (the login + dashboard path) and heavy visualisation
        // libs load on demand when the user opens those pages.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          const pkg = packageOf(id)
          // Core framework — needed by every page; keep tiny.
          if (REACT_PACKAGES.test(pkg)) return 'vendor-react'
          // Error instrumentation — on every page, but independently updated.
          if (id.includes('@sentry/') || id.includes('@sentry-internal/')) return 'vendor-sentry'
          // Supabase + api surface — on every page that hits the API.
          if (id.includes('@supabase/') || pkg === 'iceberg-js') return 'vendor-supabase'
          // Maps — only by the handful of pages that render geography.
          if (id.includes('mapbox-gl') || id.includes('maplibre-gl') || id.includes('@mapbox/')) {
            return 'vendor-maps'
          }
          // Animation — framer-motion / motion-dom; loaded by pages with transitions.
          if (id.includes('framer-motion') || id.includes('motion-dom') || id.includes('motion-utils')) {
            return 'vendor-motion'
          }
          // Graph layout (dagre) — only by the /ci runner map, which is lazy.
          if (id.includes('@dagrejs/')) return 'vendor-graph-layout'
          // Data table runtime — only by list pages. v9 splits the
          // implementation across table-core and TanStack Store; those
          // must stay out of the preloaded misc chunk.
          if (
            id.includes('@tanstack/react-table') ||
            id.includes('@tanstack/table-core') ||
            id.includes('@tanstack/react-store') ||
            id.includes('@tanstack/store') ||
            id.includes('@tanstack/react-virtual')
          ) {
            return 'vendor-table'
          }
          // What every page starts with, named one by one.
          if (START_PACKAGES.test(pkg)) return 'vendor-misc'
          // The rest goes where it is used. A catch-all here put the Markdown engine and the map library
          // into the start of every page (2026-12-27). A named chunk for the map library did the same: it
          // took React in with it.
          return undefined
        },
      },
    },
  },
  server: {
    port: 6464,
    // Bind IPv4 explicitly — Windows Node can listen on ::1 only, which breaks
    // Playwright/curl against 127.0.0.1 and breaks the Vite proxy for some clients.
    host: '127.0.0.1',
    // pnpm workspace packages resolve via symlinks under ../../packages;
    // without this, Vite 8 refuses to serve/transform @mushi-mushi/web (mushi-self.ts).
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd())],
    },
    proxy: {
      // Same-origin proxy for Edge Functions — see resolveApiUrl() in env.ts.
      '/functions': {
        target: DEV_SUPABASE_TARGET,
        changeOrigin: true,
        secure: true,
      },
      // Forward the testers public marketplace to its own Next.js dev server.
      // Run `pnpm --filter @mushi-mushi/testers dev` on port 3001 separately.
      '/mushi-mushi/testers': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        ws: true,
      },
    },
  },
})
