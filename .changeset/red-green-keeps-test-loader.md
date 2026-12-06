---
'@mushi-mushi/cli': patch
---

The local red-green check runs a TypeScript `node:test` file the way its package.json script does: `tsx … --test` through tsx with the script's own flags (for example `--tsconfig`), and `node --import tsx --test` with its loader. It used to run them as plain `node --test`, so the test failed to load and the check said "the test fails with the fix". With no tsx installed it now says no runner instead.
