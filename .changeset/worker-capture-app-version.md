---
'@mushi-mushi/cli': patch
'@mushi-mushi/ux': patch
---

Phone captures taken by `mushi work --daemon` now record which build they show. The worker reads the app's version name and code from the emulator after it installs the build, and `mushi ux` now runs @mushi-mushi/ux 0.5.2 or later, the first that sends them with the upload. Before, the run said "version not recorded".
