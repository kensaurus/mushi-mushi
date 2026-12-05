---
"@mushi-mushi/cli": patch
---

`mushi worker install` writes `SuccessExitStatus=143` into the Linux service, so stopping or restarting the worker is a clean stop instead of "Failed with result 'exit-code'". Crashes still restart. The CLI docs gain "Updating a worker": update the copy the service runs (`npm i -g --prefix <its prefix>`), then restart.
