---
'@mushi-mushi/cli': patch
---

Local worker commits now carry a `Mushi-Model` trailer, and the fix PR's line names the model (`model grok-4.7-xhigh, host …, lane …`), so every change says which model wrote it. The console's quality gate (ADR 0102) reads the same model from the claim.
