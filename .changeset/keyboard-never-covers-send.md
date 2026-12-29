---
"@mushi-mushi/web": patch
---

In Android apps whose page stays at full height behind the keyboard, the report form now moves above it: Send stays in sight and the form scrolls. The widget listens to the window events of Capacitor's Keyboard plugin. An app without that plugin needs to add `@capacitor/keyboard`; on websites nothing changes.
