---
'@mushi-mushi/cli': patch
---

A worker with `"sandbox": "off"` no longer runs a code-read audit with any agent (before, only Cursor audits were refused). The server also stops handing such a machine security reports, reports whose fix is high risk or of unknown risk (one that names no file), and audits; the claim says why.
