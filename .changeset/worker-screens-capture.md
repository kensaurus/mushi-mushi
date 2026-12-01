---
'@mushi-mushi/cli': minor
---

`mushi work --daemon` can take Screens captures of a phone app on your own computer. When it finds adb and an Android emulator (Android Studio's SDK on Windows is found by itself; set `capture` in `worker.json` to choose the AVD, a Windows task that starts it, or a lock file to respect), it tells Mushi it can capture. "Capture now" on Screens then builds the app on GitHub, and the worker downloads the build, starts or reuses the emulator, clears and installs the app, opens each screen inside its WebView, takes the screenshots and sends them with `mushi-ux upload --score`. An emulator the worker started is stopped again. The worker key reaches only that capture's run, and the worker never prints the build address or a key.
