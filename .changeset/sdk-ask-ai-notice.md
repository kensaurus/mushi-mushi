---
'@mushi-mushi/web': patch
'@mushi-mushi/react-native': patch
'@mushi-mushi/core': patch
---

The Ask tab now always says it is an AI assistant ("AI assistant · answers can be wrong", translated in every SDK language), above the thread on web and React Native. Operators can still set the tab label and greeting; they cannot replace or hide this notice. Each AI reply in the web widget carries `data-ai-generated="true"`, and `MushiAssistantReply` gains optional `ai_generated` and `model` fields that the server now returns.
