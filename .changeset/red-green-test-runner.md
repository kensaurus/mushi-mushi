---
"@mushi-mushi/cli": patch
---

`mushi work`'s red-green check runs each test the agent wrote with the runner the repo uses for it: the package.json script that names the file (or its folder), `node --test` for a file that imports `node:test`, else the package's vitest or jest. When a runner reports that it found no test files (the file is outside its include), the check is skipped instead of reporting "the test the agent wrote fails with the fix". Before, a `node --test` guard test in a vitest repo was run through vitest and the PR carried that false warning.
