---
'@mushi-mushi/ux': patch
'@mushi-mushi/cli': patch
---

A screen check no longer counts the development server's live reload (Next.js and Vite) as errors of the page, and keeps the words of each error. A pull request is held for a new error, not for the same one printed once more.
