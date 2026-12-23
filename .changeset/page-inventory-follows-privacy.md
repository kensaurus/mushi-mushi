---
"@mushi-mushi/web": patch
"@mushi-mushi/core": patch
"mushi-mushi": patch
---

Page inventory (`capture.discoverInventory`) now follows Do Not Track, Global Privacy Control and the analytics consent, like visits. With `analytics: { consent: 'required' }` it starts after `setConsent('granted')`. `analytics: { respectDoNotTrack: false }` counts for it too.
