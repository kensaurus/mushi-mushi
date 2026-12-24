---
"@mushi-mushi/cli": patch
---

`mushi sourcemaps upload` sends each map's path and release, its hash and size (and its Debug ID with `--inject`), never its content. The files stay on your machine. A self-hosted server from before this release records them without the size.
