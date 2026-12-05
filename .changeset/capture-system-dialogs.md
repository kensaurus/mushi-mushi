---
'@mushi-mushi/cli': patch
---

A phone capture no longer photographs Android's system dialogs as the app's screens. Before each picture it looks for an "isn't responding" or "keeps stopping" dialog, presses Wait (or Close app, or Back) and looks again, up to three times. A screen the dialog stays over is left out, and a capture where it stayed over every screen fails with a message that says the emulator was too busy.
