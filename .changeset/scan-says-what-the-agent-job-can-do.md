---
"@mushi-mushi/cli": patch
"mushi-mushi": patch
---

`mushi security scan` says what a stranger could do with an AI agent in your GitHub workflow.

- When the job can write, the finding names what it can write and stays high.
- When its permissions are read-only and the only secret is a model key, such as `ANTHROPIC_API_KEY`, the finding is one level lower: medium instead of high. It then no longer fails CI by default; use `--fail-on medium` to keep that. Any other secret keeps it high.
- When there is no `permissions:` line, the finding says that the repository's default decides and that the scan does not know it, where to look on GitHub, and which line to add.
