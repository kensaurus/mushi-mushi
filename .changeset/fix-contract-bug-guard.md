---
"@mushi-mushi/cli": patch
---

The fix contract `mushi work` gives a coding agent now asks for the failing test before the fix, an assertion on what the user should see, and a `mushi-report: <report id>` comment above it, so the test becomes the bug's guard (ADR 0129). A bug that only shows in a browser gets a Playwright spec tagged `@mushi-guard` when the repository already runs Playwright.
