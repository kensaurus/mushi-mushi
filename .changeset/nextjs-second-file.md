---
"@mushi-mushi/cli": minor
---

Setup in a Next.js app now prints both files. The report button shows only once `app/layout.tsx` (or `pages/_app`) uses the provider, so the setup prints that edit too, with the paths of your app, and says so.

"SDK added to your app's code" is ticked only when your app really starts the SDK. Until then it says "added, not yet used" and what to do. `mushi doctor` warns about the same thing.

`mushi test` marks its report as a test, so the first report from your own app still gets the full diagnosis.
