---
'@mushi-mushi/cli': patch
---

`mushi index ./build` reads the folder you name. Until now it sent nothing and gave no reason, because folders such as `build` and `dist` were skipped even when the command named one. Such folders inside the one you name are still skipped.
