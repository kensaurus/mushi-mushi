---
"@mushi-mushi/capacitor": patch
---

On iOS and Android, emails, tokens and phone numbers are now also taken out of a report's `metadata`, at any depth, before it leaves the phone, and the sign-in code out of an address in a text. Before, only the description, the summary and the breadcrumbs were cleaned there. Who the report is about (`user`, `userId`, `userEmail`, `userName`) stays as you sent it.
