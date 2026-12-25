# In-SDK Ask assistant

Source: https://kensaur.us/mushi-mushi/docs/sdks/assistant

---
title: In-SDK Ask assistant
description: The Mushi Mushi widget's Ask tab answers end users' questions from the current page and your knowledge corpus, using your own LLM key, with every turn logged.
---

# In-SDK Ask assistant

The Mushi Mushi widget can show an **Ask** tab so end users get answers grounded in
the current page context and an operator-authored knowledge corpus. It uses your
BYOK LLM key, and every turn is logged.

This is the public summary. Operator deep-dive (security model, schema, API):
[`docs/SDK_ASSISTANT.md`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_ASSISTANT.md)
in the monorepo.

## What it does

- End users ask questions about the screen they are on.
- Answers are grounded **only** in SDK-published page context + your knowledge
  corpus (no cross-user RAG in v1).
- `POST /v1/sdk/assistant`: rate-limited, BYOK via Anthropic/OpenAI, structured
  `{ kind: 'answer' | 'clarify', … }` replies.
- A message has at most 2,000 characters. A longer one gets an answer that says so,
  with `too_long: true`; no model reads it.
- Turns are audited in `sdk_assistant_messages`.

## AI disclosure

The EU AI Act (Art. 50) requires people to know when they talk to an AI, and AI
text to be marked. The SDK does both for you:

- The Ask tab always shows "You're chatting with an AI, not a person. Answers can be wrong."
  above the thread, in every SDK language, on web and React Native. Your label and
  greeting are still yours; they cannot replace or hide this notice.
- Each reply from `POST /v1/sdk/assistant` carries `ai_generated: true` and the
  `model` that wrote it. The web widget marks each AI reply with
  `data-ai-generated="true"`, and the stored row records the same mark.

If you build your own Ask UI on the API, show the same notice.

## Enable it

1. In the admin console → project → SDK / Assistant settings, turn the assistant
   on and set greeting / label / suggestion chips.
2. Optionally author a knowledge corpus (secret-scanned, 40k char cap).
3. Ensure a BYOK Anthropic or OpenAI key is configured for the project.
4. Ship a host SDK that includes the Ask tab (`@mushi-mushi/web` **1.17.0 or
   later**, and the framework wrappers that depend on it).

`GET /v1/sdk/config` returns the `assistant` block so the widget can show the
tab without a rebuild when you toggle it in the console.

## SDK surface (host app)

Publish page context so answers stay on-topic:

```ts
mushi.publishPageContext({
  route: location.pathname,
  title: document.title,
  summary: 'Checkout: payment step',
})
```

Open the Ask tab programmatically when useful:

```ts
mushi.openAssistant()
```

`publishPageContext()` also accepts `filters` and `selection` (`{ kind, id, label? }`),
and `null` clears the context. See
[`docs/SDK_ASSISTANT.md`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_ASSISTANT.md)
for the full contract.

## Security (short)

- No per-user data fetch from the assistant path.
- System prompt forbids secrets / source / env disclosure.
- Knowledge corpus is secret-scanned on write.
- Optional `X-Mushi-User-Token` is audit-only.
