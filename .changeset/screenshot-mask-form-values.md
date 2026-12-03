---
'@mushi-mushi/web': minor
'@mushi-mushi/core': minor
---

Screenshots now mask what people typed into form fields by default. Text inputs, textareas, selects and `contenteditable` areas show dots of the same length, in DOM screenshots and in tab-share captures. Labels, placeholders and buttons stay readable. To keep the values, set `privacy: { unmaskInputs: true }`. Password and card fields stay blacked out either way. React Native capture is not covered by this change.
