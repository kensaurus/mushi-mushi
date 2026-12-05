---
"@mushi-mushi/cli": patch
---

`mushi worker install` keeps the worker key in `~/.config/mushi/worker.key` (mode 0600) on Linux, where the background service has no unlocked keychain. A key saved to the keychain from a WSL or ssh shell was out of the service's reach, and the worker stopped with "No worker key".

It also writes the API endpoint into the worker config (the flag, `MUSHI_API_ENDPOINT`, the CLI login's, else Mushi Cloud's), so a key from the console's Workers tab installs with `--key-stdin` on a machine that never ran `mushi login`.
