---
"@mushi-mushi/ux": minor
"@mushi-mushi/cli": minor
---

A fix's or a pull request's pages are opened once before the first picture and then loaded twice on each side, so a page that was still being built or a request that failed once is no longer taken for a difference. The capture stops starting loads when its time is used up, and each page keeps the commit it was taken from.
