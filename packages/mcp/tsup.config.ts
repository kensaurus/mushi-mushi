import { chmod, readFile, writeFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

/**
 * One build for the stdio binary and the library entries, so code they share
 * (the server, catalog, report shapes) ships once as a chunk instead of being
 * bundled into both dist/index.js and dist/server.js.
 */
const BIN = 'dist/index.js';
const SHEBANG = `#!/usr/bin/env node${String.fromCharCode(10)}`;

export default defineConfig({
  entry: {
    // Binary entry — the stdio MCP server that npx/node runs directly.
    index: 'src/index.ts',
    // Library entries — the catalog and server factory for consumers (admin UI,
    // smoke tests, parity guards), free of the stdio entry-point side effects.
    catalog: 'src/catalog.ts',
    server: 'src/server.ts',
    branding: 'src/branding.ts',
    'feature-groups': 'src/feature-groups.ts',
    clients: 'src/clients.ts',
  },
  format: ['esm'],
  dts: true,
  splitting: true,
  // The `build` script empties dist/ once, before tsup starts.
  clean: false,
  target: 'node18',
  // @sentry/node is an optional peer, imported only when MUSHI_MCP_SENTRY_DSN is
  // set (src/optional-sentry.ts) — it must stay a runtime import, never bundled.
  external: ['@modelcontextprotocol/server', '@modelcontextprotocol/core', 'zod', '@mushi-mushi/core', '@sentry/node'],
  // Only the binary gets the shebang; a banner would stamp every chunk and
  // library entry the console imports.
  async onSuccess() {
    const js = await readFile(BIN, 'utf8');
    if (!js.startsWith('#!')) await writeFile(BIN, SHEBANG + js);
    await chmod(BIN, 0o755);
  },
});
