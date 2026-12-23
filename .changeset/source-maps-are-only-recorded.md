---
'@mushi-mushi/cli': minor
---

The help of `mushi sourcemaps upload` says what it does: it records which source maps a release has (name, hash, size) and does not make stack traces readable. The packaged GitHub Action no longer runs it by default; set `upload-sourcemaps: 'true'` to keep it. Files the release already has are skipped again instead of sent every time.
