---
"@mushi-mushi/cli": patch
---

`mushi worker install` keeps the worker key in `~/.config/mushi/worker.key` (mode 0600) on Linux, where the background service has no unlocked keychain. A key saved to the keychain from a WSL or ssh shell was out of the service's reach, and the worker stopped with "No worker key".
