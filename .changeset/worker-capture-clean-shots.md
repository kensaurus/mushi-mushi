---
'@mushi-mushi/cli': patch
---

Phone captures taken by `mushi work --daemon` no longer show Mushi's own report sheet. Before each screenshot the worker hides the sheet in the app's WebView and retakes the picture if it still shows. It also waits up to 8 seconds more when a screen still shows text keys ("lessonStepStory") instead of words. The device is now named in plain words from its Android version ("Android 16 emulator"), not the emulator's own name.
