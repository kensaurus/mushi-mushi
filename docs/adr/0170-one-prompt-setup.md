<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0170. One prompt setup: an agent proposes settings, a person presses once, one undo

Status: Accepted 2026-12-29 (owner, on a page that asked whether to build it now or wait until 31 January 2027:
"proceed with implementation - make sure you test thoroughly after implement and release")
Date: 2026-12-29
Serves promise: N3 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0088](0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md) (a third kind of request)
Related: ADR [0060](0060-one-package-for-users.md) (no new package name), ADR 0068 (a value in the app's own code wins).
Code: `_shared/setup-core.ts`, `_shared/setup-settings.ts`, `_shared/setup-run.ts`, `api/routes/setup.ts`,
`api/routes/approvals.ts`, `apps/admin/src/components/SetupPlanRow.tsx`.

## Context

Setting an app up means finding a dozen settings on several pages. A person can say what they want in one sentence, and
their AI agent can turn that into settings. An agent that saves them directly leaves the person with changes they never
saw. Asking for each one separately is a row of questions nobody reads.

Lazycow, another KENSAURUS app, had the same need and already worked this way. Its four rules are kept: a plan of rows with
before, after and a reason; one press by a person; nothing outside a fixed list; one undo that keeps what the person
changed afterwards.

## Decision

1. **The agent proposes, a person presses.** `setup_options` lists what can be set and how it is set now.
   `propose_setup` stores one plan. No tool, API key, Slack button or agent account can press or undo. Only a signed-in
   owner or admin can, who may change these settings by hand too.
2. **It is a request like a merge.** The plan is an approval of kind `settings_setup` on "Waiting for your OK". There is no new
   table, page or menu entry. Its rows never change; it is used once and expires after 24 hours. A newer plan replaces the
   waiting one, so a person never chooses between two.
3. **One bad value refuses the whole plan** and names the setting. A person never approves half of what the agent meant.
4. **The press writes only the rows shown and ticked**, in one write, so all of it is saved or nothing is. A setting that
   changed since the plan was made is left alone, and the row says so.
5. **One undo** puts back what the press set, except what was changed since.
6. **The list is short and fixed in code**: the feedback button's look, the screenshot notice's text, the assistant's
   texts, and which alerts are sent. Never on it: signing in, keys, addresses, channels, members, spending (so not the
   assistant's switch either), approving, deleting, and hiding the bug button or the screenshot notice. A test holds the
   list.
7. **The rules live in one file that imports nothing** (`setup-core.ts`), so another app can use it as it is. It becomes a
   free package once a second app runs on it. ADR 0060 asks for one package for users, so until then no name is
   published.

## Amendment 2026-12-29: new users meet it in the "add the report button" step

The owner decided that new users meet one-prompt setup as the second step, after the first diagnosis.

- The step opens with one request to copy for the coding agent. The script tag, the command and the code stay below it.
- The request is a different text from the one for a connected agent. It installs the button, connects the agent, and
  names the line to paste after the restart an editor needs before it sees new tools. It holds no key.
- It is part of the existing step. The count stays at four, and "connect GitHub" still waits for the first real report.
- Only owners and admins see it: making the app's key and pressing the plan are theirs.
- An app that has checked in no longer sees it.

## Consequences

- `set_widget_settings` stays: an agent with a write key can still change the button's look directly, without a plan. Its
  description now points to `propose_setup` for more than one change.
- A setting kept outside `project_settings` needs a transaction before it may join the list, or point 4 stops being true.
- The plan holds the person's wish and texts for as long as the approval is kept. Text that looks like a key is refused.
- Both tools are in the `core` and `vibe` starting sets, which grow from 12 to 14 tools. The hosted server cannot turn a
  toolset on mid-session, so on the ordinary address the copied request ended in "change the address and reconnect"
  (live test, 2026-12-29).
