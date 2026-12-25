---
'@mushi-mushi/mcp-ci': minor
---

The GitHub Action (`uses: kensaurus/mushi-mushi/packages/mcp-ci@master`) runs this npm package in the version of the action you name. The runner needs Node.js 20.19 or newer. `check-coverage` reads the counts per status, so it fails a step whose reports are not classified, and it also fails when the server sends no counts or `min-coverage` is not a number from 0 to 1.
