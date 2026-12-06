---
"@mushi-mushi/cli": patch
---

A stop signal now ends the CLI even when one of Node's background threads is stuck, for example on a DNS lookup that never answers. After its cleanups (8 s at most), the CLI raises the signal again with no handler attached, so the process ends at once with status 130 (SIGINT) or 143 (SIGTERM). Before this, a stuck thread could keep `process.exit` waiting: an idle `mushi work --daemon` then outlived systemd's 90 s stop timeout and was killed. Upgrade: nothing to do; the worker unit's `SuccessExitStatus=143` and systemd's default success for SIGTERM both cover the new exit. On Windows the CLI exits as before.
