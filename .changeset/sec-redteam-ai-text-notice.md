---
'@mushi-mushi/web': patch
'@mushi-mushi/react-native': patch
'@mushi-mushi/core': patch
---

The widget says when an AI is talking or wrote the text (EU AI Act Art. 50). The Ask assistant always shows "You're chatting with an AI, not a person." above the conversation, even when the host sets its own greeting, and its answers carry `data-ai-generated`. In "Your reports", a title the classifier wrote is marked, and one line under the list says the titles are written by AI. The lines come in English, Spanish, Japanese, Thai and Chinese; a custom locale without them falls back to English. `MushiReporterReport` gains the optional `title_ai_generated` field.
