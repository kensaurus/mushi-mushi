/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

// Build-time constants injected via Vite's `define` config (see
// apps/admin/vite.config.ts). These get statically replaced at build time
// so they're safe to read from any module without a runtime fetch.
declare const __APP_VERSION__: string
declare const __BUILD_SHA__: string
/** ISO instant of the build (UTC). Format with lib/buildInfo.ts. */
declare const __BUILD_TIME__: string
