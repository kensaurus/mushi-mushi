---
"@mushi-mushi/cli": minor
"mushi-mushi": patch
"@mushi-mushi/angular": patch
---

In an Angular app the setup writes your project ID and key to `src/environments/mushi.ts`, with the address of your own server if you use one, and prints the `app.config.ts` code that reads it. The Angular CLI reads no `.env.local` and has no `import.meta.env`. `mushi connect` writes the same file and `mushi doctor` finds it.
