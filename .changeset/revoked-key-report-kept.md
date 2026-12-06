---
"@mushi-mushi/core": patch
"@mushi-mushi/web": patch
---

A report sent while the page still has a revoked or changed project key is kept, not dropped. The server answers 401 (`INVALID_API_KEY`); the widget used to call that a quota or billing problem and lose the report. Now the reporter reads "This app's Mushi key was revoked or changed; your report is saved and will be sent when it's fixed.", the report waits in the offline queue, and the queue retries with a growing wait (1 minute, doubling to 30 minutes) until the page has a valid key, without charging those tries against its give-up limit. Queued reports still leave after 24 hours, as before. A 403 (a key without the report scope) is still dropped at once. Upgrade: nothing to change. Rollback: pin the previous version; queued rows are kept in the same format.
