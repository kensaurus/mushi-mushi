---
"@mushi-mushi/cli": patch
---

A fix's screen capture in the bubblewrap sandbox can start its capture tool again when `MUSHI_UX_BIN` points to a global install under the home folder. The sandbox now shows that package read-only. Before, every branch capture failed with `MODULE_NOT_FOUND` before taking a page.
