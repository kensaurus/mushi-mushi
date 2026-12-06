---
"@mushi-mushi/cli": minor
---

A worker can answer an app's shadow runs on its own model server (local models, release 9). Add `localModels` to `worker.json`: an OpenAI-compatible `baseUrl` (Ollama, vLLM, LM Studio, llama.cpp; this machine only unless `"allowNetwork": true`), the `models` tags it serves, and optionally `apiKeyEnv`, the name of the variable that holds the server's key. The daemon then takes `local_infer` work for apps it has a lane for: after the cloud model has decided a quick check or a classification, it runs the same prompt on the local model and posts the answer, which Mushi only compares. The server never sends an address, a path or a command. Without `localModels` nothing changes. The privacy policy (version 10, section 5) describes these opt-in shadow runs.
