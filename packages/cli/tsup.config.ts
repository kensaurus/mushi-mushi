import { chmod, readFile, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsup'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string
}

const define = {
  __MUSHI_CLI_VERSION__: JSON.stringify(pkg.version),
}

/**
 * One build for the `mushi` binary and the library entries, so code they
 * share (the init wizard, detection) ships once as a chunk instead of being
 * bundled into both dist/index.js and the library chunks.
 */
const BIN = 'dist/index.js'
const SHEBANG = `#!/usr/bin/env node${String.fromCharCode(10)}`

export default defineConfig({
  entry: {
    // The bin module exports nothing, but it is also the package's "." export
    // (packages/launcher resolves the CLI through it), so its empty
    // declaration file is emitted too.
    index: 'src/index.ts',
    init: 'src/init.ts',
    detect: 'src/detect.ts',
    version: 'src/version.ts',
    'wizard-args': 'src/wizard-args.ts',
    'wizard-bin': 'src/wizard-bin.ts',
  },
  format: ['esm'],
  dts: true,
  splitting: true,
  clean: true,
  target: 'node20',
  define,
  // @napi-rs/keyring is an optional N-API dep with platform-native .node
  // binaries. We load it via require() at runtime (gracefully if absent),
  // so tsup must not try to bundle or resolve the platform-specific files.
  external: ['@napi-rs/keyring'],
  // Only the binary gets the shebang; a banner would stamp every chunk.
  async onSuccess() {
    const js = await readFile(BIN, 'utf8')
    if (!js.startsWith('#!')) await writeFile(BIN, SHEBANG + js)
    await chmod(BIN, 0o755)
  },
})
