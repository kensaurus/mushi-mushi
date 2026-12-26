---
'@mushi-mushi/cli': minor
---

`mushi index` works without GitHub: on a server from this release on, diagnoses and fix prompts read the files you send, and the command's last line says so. Until now they read them only in an app with a connected repo. If indexing is switched off for the app's repo, the server reads none of its code, and the command tells you where to switch it on. A file of which nothing could be stored, for example without an OpenAI key, now counts as failed and shows the reason; before, it was printed as `ok … 0 chunks`. A file of which only some parts could be stored counts as failed too.

On such a server, uploading the same folder again embeds only the code that changed. The plan's file limit now holds for uploads: when the index is full, new files are not taken, and the command says how many were taken and how many were not.
