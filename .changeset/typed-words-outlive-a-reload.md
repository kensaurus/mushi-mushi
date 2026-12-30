---
"@mushi-mushi/web": minor
"@mushi-mushi/core": patch
---

Words typed in the bug form come back after a reload, in the same tab, for up to an hour. A new tab starts empty. They stay on the device, with the rules of a report saved offline: personal data removed, encrypted, not kept at all when `offline.enabled` is `false` or the browser cannot encrypt. They are deleted once the report is sent or saved, when the form is closed, when the person signs out, when the tab is closed, and after an hour.
