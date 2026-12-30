---
"@mushi-mushi/core": patch
---

Reading kept reports always ends. Before, a browser that dropped its storage connection in the middle of a read could stop the sending of kept reports until the page was loaded again.
