---
'@mushi-mushi/cli': minor
---

`npx mushi-mushi` now looks for your app's sign-out code and warns when it finds no Mushi `reset()` near it. Calling `reset()` on sign-out is required: it starts the next person on the device with none of the last person's reports. The check only reads your source files.
