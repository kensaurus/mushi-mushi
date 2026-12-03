---
'@mushi-mushi/cli': patch
'@mushi-mushi/core': patch
'@mushi-mushi/mcp': patch
'@mushi-mushi/react-native': patch
'@mushi-mushi/ux': patch
'@mushi-mushi/plugin-bugsnag': patch
'@mushi-mushi/plugin-discord': patch
'@mushi-mushi/plugin-github-issues': patch
'@mushi-mushi/plugin-msteams': patch
'@mushi-mushi/plugin-rollbar': patch
'@mushi-mushi/plugin-slack-app': patch
---

The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
