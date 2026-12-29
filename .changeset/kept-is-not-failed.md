---
"@mushi-mushi/react-native": patch
---

A report that is saved on the phone because it could not be sent no longer looks like a failure. The form makes room for a receipt that says the report is waiting and goes out by itself, so nobody presses Send twice. A report that could not be saved, or that the server will never accept (refused as not valid, or too large even without its picture), says so and keeps the text. Such a report used to be saved as well and held back every later one. All of these messages now come in the language of the form.
