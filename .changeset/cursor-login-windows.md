---
'@mushi-mushi/cli': patch
---

Worker: "Use Cursor credits on this worker" signs in on Windows too. The sign-in started `cursor-agent` by its bare name, which is a `.cmd` shim on Windows, so it failed with ENOENT; it now starts the CLI's own node.exe, as every other Cursor run does.
