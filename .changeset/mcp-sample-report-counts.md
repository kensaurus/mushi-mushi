---
'@mushi-mushi/mcp': minor
---

`get_recent_reports` now says how many sample, test and seed reports it left out (`hidden: { sample: n }`). When an app has no real report yet it returns those reports as the console's Bugs list does, each marked `sample: true`, with `samplesShown: true`. `triage_next_steps` reports the same count and never turns a sample into a step. `get_account_overview` gives each project's left-out sample count beside `recentReportCount`.
