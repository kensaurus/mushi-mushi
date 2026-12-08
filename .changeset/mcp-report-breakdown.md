---
'@mushi-mushi/mcp': minor
---

Experience promise (ADR 0131): the report tools say how the user's experience broke.

- **`get_recent_reports`** returns `eb_primary`, `eb_secondary` and `reporter_feeling` on each report, and takes a new optional `breakdown` filter: one code (`ack` nothing happened, `wait` kept waiting, `con` lost my place, `reg` it went back, `dup` happened twice, `exp` not expected, `mis` numbers or status disagree, `dead` stuck, `void` empty, `lang` wrong words, `hab` moved what I knew, `body` hard to use, `other` acted behind my back, `none`) or a family letter for every code in it (`T` time, `R` reality, `F` failure, `W` words, `B` body and habit, `O` others, `N` no impact). Any other value is refused before a request is sent.
- **`get_report_detail`** also returns `experience` (what the user was trying to do, and the diagnosis layer by layer, each hypothesis with what it predicts and the test that would rule it out) and `reporter_kind` (end user, operator, agent or machine).

The fields are null until a report is diagnosed, and on servers that do not have them yet. No new tools.
