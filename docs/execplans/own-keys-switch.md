# A switch for Mushi Mushi's AI keys: `PLANNED`

Written 2026-12-25 (BL-417). For the release after 26 December. No code yet.

**What it is.** One setting per app: **If my keys fail, use Mushi Mushi's keys**. It is on for every app that exists
today, so nothing changes until somebody turns it off. Off means Mushi Mushi's keys are never used for this app,
whatever the reason: no key, a refused key, no credit left. AI work waits instead.

It is not the AI privacy setting. AI privacy says which providers may see the text; this says whose key and whose
account the call runs on. **Keep nothing** goes on keeping Mushi Mushi's keys out, with the switch on or off.

## What somebody sees

- **Adding a key** (console, `mushi keys add`, `add_byok_key`) asks once. The answer counts for the apps the key serves
  that day. An app added later starts with the switch on. The CLI and the tool leave the setting as it is when no
  answer is given, and say what it is.
- **Settings → AI keys** has the switch, under the keys.
- **Off with only a Claude key** is allowed. A line under the switch then says: "Search and finding similar bugs need an
  OpenAI or OpenRouter key. They stop until you add one."
- **A bug that waits** says why, with a **Check AI keys** button:
  - "Your OpenAI key was refused. Diagnosis waits until it works."
  - "Your OpenAI key is out of credit. Diagnosis waits until it works."
- Waiting bugs go on by themselves when a key is added or a test finds a key working again.

## How it is built

1. **Setting.** `project_settings.require_byok` exists (default `false`: Mushi Mushi's keys may be used). The console
   shows it the other way round. No migration is planned.
2. **Where it counts.** In the three places that hand out Mushi Mushi's keys, never at the single AI calls:
   `_shared/byok.ts` (the list of keys for a provider), `_shared/embeddings.ts` (search and similar bugs, also after a
   refused key) and `_shared/llm-failover.ts` (`withPlatformRoute`). One helper answers for all three. Every AI call for
   an app goes through one of them, and a test keeps it so. If the setting can't be read, the call stops with a message
   and is tried again later.
3. **Waiting.** A stop is a state the owner chose, like the monthly AI budget: a sentence on the bug, no failed try
   counted, no Sentry error. The first look at a report must wait too, and not go on with its simple rules.
   Files: `fast-filter`, `classify-report`, `_shared/triage-queue-text.ts`.
4. **Going on.** Adding a key, turning the switch on, or a test that finds a key working starts the waiting bugs of the
   apps that key serves, a few at a time.
5. **Changing it.** A route beside `ai-privacy` in `api/routes/byok-keys.ts`, for the same people, with an audit row.
   `api/routes/evolution.ts` reports the real value, and `PrivacyPostureBadge.tsx` says "Only your own AI keys".
6. **Mushi Mushi's own checks.** The switch covers every call that carries the app's data, the calls Mushi Mushi makes for
   itself included (decided 2026-12-25). When it is off and the app has no key that works, such a check is left out for
   that app, and the page that shows its result says so. A call about several apps leaves this app's data out. To go
   through: `judge-batch`, `generate-synthetic`, `intelligence-report`, `library-modernizer`, `mistake-clusterer`,
   `mistake-summarizer`, `prompt-auto-tune`.
7. **Docs.** `security/byok.mdx` first, then every page that says whose key a call runs on.

## Done when

- [ ] With the switch off, no AI call of the app runs on Mushi Mushi's keys. A test for each of the three places, each
      with no key, a refused key and a key without credit.
- [ ] A setting that can't be read stops the call, in all three places.
- [ ] An app that never touched the switch behaves as before.
- [ ] A waiting bug says why, uses up no try, and goes on after a key is added or works again.
- [ ] Console, CLI and MCP ask the same question and give the same answer about the current state.
- [ ] With the switch off and no key that works, Mushi Mushi's own checks leave the app out, and the page says so.
- [ ] Off with only a Claude key: diagnosis runs, search and similar bugs stop, and the line says so.
- [ ] Somebody who may only view the app can't change it, and each change is in the audit log.
