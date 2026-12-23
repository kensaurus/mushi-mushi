---
'@mushi-mushi/plugin-jira': minor
---

New: `createJiraWebhookReceiver` brings changes from Jira back. When Jira says that the issue of a bug report was fixed, the report is marked fixed. Any other end, such as "Won't do", leaves a team note and the report stays open. A new Jira comment is kept as a team note too.
