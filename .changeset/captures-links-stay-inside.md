---
"@mushi-mushi/mcp": patch
"@mushi-mushi/ux": patch
---

Uploading a folder of screenshots no longer follows a link that leads out of that folder. Before, a `facts.json` or a screen folder that was a link to another place on the computer was read and sent to your own project; a downloaded folder could contain such a link. Now nothing is sent and the message names the link (issue 1660).
