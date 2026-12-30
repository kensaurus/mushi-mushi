---
"@mushi-mushi/capacitor": patch
---

On iOS and Android, emails, tokens and phone numbers are now also taken out of a report's `metadata`, at any depth, before it leaves the phone, and the sign-in code out of an address in a text. Before, only the description, the summary and the breadcrumbs were cleaned there. Who the report is about (`user`, `userId`, `userEmail`, `userName`) stays as you sent it. An email written with `%40` in an address is taken out as well, and a full ISO time stays readable. What you switched off in `pii` now stays in every field; until now the last cleaning before sending ignored that setting. On Android a whole number in `metadata` stays whole, also in a report that waited offline.
