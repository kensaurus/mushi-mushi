---
"@mushi-mushi/cli": patch
---

`mushi setup` has `--project-id`, and without a terminal it never makes a new project: it uses the configured project or the one named like your app, and otherwise stops and lists yours. In a terminal it says so before it makes one. It never writes an entry for one project with the key of another. When the account that approved in the browser does not have the project, you see which projects it has and what to do. An approved sign-in is no longer called incomplete when only the key could not be made. Without a terminal, each step of the wizard is one plain line, not a drawn spinner.
