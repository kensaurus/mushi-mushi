---
'@mushi-mushi/cli': minor
---

The worker no longer runs a local model beside the cloud model to compare the two. A `localModels` entry in `worker.json` is ignored, so an older file still loads and you can delete the entry.
