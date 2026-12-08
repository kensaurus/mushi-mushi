---
'@mushi-mushi/core': minor
'@mushi-mushi/web': minor
---

Experience promise (ADR 0131): a "What happened?" choice on the report screen, and an honest "fix merged" status in My reports.

- **"What happened?" on the report screen.** Under the description the widget now offers seven optional choices, such as "Nothing happens or it takes forever", "Stuck after an error" and "The numbers or status don't add up", as one keyboard and screen reader radio group, in English and Japanese (other locales show English). The reporter can skip it: Send never waits on it, and a second tap clears a pick. It is not shown for an Idea. Only the chosen value is sent, as the new optional `MushiReport.feeling` (`MushiReportFeeling`; the list is exported as `MUSHI_REPORT_FEELINGS`), and the server keeps it as evidence for triage. On by default; `widget: { feelingStep: false }` turns it off, and `widget: { feelingStep: { labels: { not_expected: '…' } } }` changes the wording of any choice.
- **"Fix merged · checking it's live" in My reports.** A report whose fix is merged but not yet seen in the app now says so, instead of "Fixed — coming in the next update", and the reporter is not asked to confirm the fix until it is live. The status comes from the new optional `fix_rollout` field (`'checking' | 'live' | 'unproven' | null`) on `MushiReporterReport` from `GET /v1/reporter/reports`; older servers do not send it and the old wording stays. The report timeline gains a `merged` event ("Fix merged — we'll tell you once it's in the app"), and the `fixed` event now reads "Fixed — does it work for you now?". All five locales (English, Japanese, Spanish, Thai, Chinese) are updated.
