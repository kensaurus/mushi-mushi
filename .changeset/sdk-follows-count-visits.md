---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
"@mushi-mushi/react-native": patch
"mushi-mushi": patch
---

The SDK follows the console's "Count visits" switch. When it is off, no visits, page views, product events or found pages leave the page; bug reports still do. The web SDK remembers the answer, so the next visit sends nothing from its first moment.
