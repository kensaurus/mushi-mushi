#!/usr/bin/env node
/**
 * After tsup: `mushi-mushi/eslint` for `import` loads the CommonJS build, so
 * the bundled rules ship once (dist/eslint.cjs), not twice (an ESM copy of
 * about 60 kB beside it). ESLint runs in Node, which imports CommonJS, and the
 * plugin object is the same one `require` gets. The types are the same file.
 */
import { copyFileSync, writeFileSync } from 'node:fs'

const dist = new URL('../dist/', import.meta.url)

writeFileSync(
  new URL('eslint.js', dist),
  `// mushi-mushi/eslint for import: the CommonJS build (one copy of the rules).
import { createRequire } from 'node:module'

const cjs = createRequire(import.meta.url)('./eslint.cjs')

/** The \`recommended\` flat config: \`mushi.configs.recommended\`. */
export const recommended = cjs.recommended
export default cjs.default
`,
)
copyFileSync(new URL('eslint.d.cts', dist), new URL('eslint.d.ts', dist))
