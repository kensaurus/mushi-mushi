<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0170. One prompt setup: an agent proposes settings, a person presses once, one undo

Status: Accepted 2026-12-29 (owner, on a page that asked whether to build it now or wait until 31 January 2027:
"proceed with implementation - make sure you test thoroughly after implement and release")
Date: 2026-12-29
Serves promise: N3 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0088](0088-every-merge-path-same-gates-and-a-person-approves-agent-merges.md) (a third kind of request)
Related: ADR [0060](0060-one-package-for-users.md) (no new package name), ADR 0068 (a value in the app's own code wins).
Code: `_shared/setup-core.ts`, `_shared/setup-settings.ts`, `_shared/setup-run.ts`, `api/routes/setup.ts`,
`api/routes/approvals.ts`, `apps/admin/src/components/SetupPlanRow.tsx`,
`apps/admin/src/components/onboarding/SetupQuestions.tsx`, `apps/admin/src/lib/setupQuestions.ts`.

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
   texts, which alerts are sent, and since 2026-12-30 how fix branches are named. Never on it: signing in, keys, addresses, channels, members, spending (so not the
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
- An app that has checked in no longer sees it. (Reversed on 2026-12-30, see the amendment.)

## Amendment 2026-12-29 (second): a person's own answers are a plan too

The owner approved a page with a drawing of this ("build it now, as you recommended").

- **Five fixed questions in the same step**: the button's words, its colour, its corner, the note under a screenshot, and
  which bugs send a message. Each has a suggested answer with its reason, "Skip this" and "Choose the rest for me" (2026-12-30: it was "Choose for me", which did the same as the suggested answer). There is no AI in
  it. They fill 10 of the 14 settings. The assistant's three texts are left out, because it is off and turning it on costs money; the branch names are an agent's to suggest, because it can read the repo.
- **A drawing of the app** shows every setting as it is now (dashed) and as answered (solid). It draws only what is
  known: the app's name, today's settings and the connected chats.
- **The same plan, press and undo.** The answers become one approval of kind `settings_setup`. A plan with no key prefix came
  from a signed-in person. The answers stay in the browser until then, and nothing is set before the press.
- **What somebody set before stays the suggestion** ("Keep it"), so taking every suggestion never undoes a choice.
- **"No change" is an answer, not an error.** A plan that matches today's settings gets `status: no_change`. Nothing is
  stored, and a plan that waits keeps waiting. This holds for agents too.
- **A plan says when its alerts reach nobody**, because Slack, Discord and Teams are not connected. The server gives the
  names of the connected chats, never an address.
- **Set up shows the plan that waits**, also after the app has checked in. An agent's plan is never replaced unseen: the
  person reads it first, or chooses to answer the questions instead.
- Left for later: a plan that grows during an agent's chat, and the older tool in the first point below.

## Amendment 2026-12-30: an app that is set up can find it too

The owner opened Settings of a connected app and wrote: "how do i access the one prompt configurator and installer from
mushi console? i dont see it anywhere ... settings could have a prompt configurator to help users configure since there are
many settings and filing methods and repo styles right?"

- **Reversed:** "An app that has checked in no longer sees it". The request and the five questions stay in the "add the
  report button" step after the check-in. First setup is unchanged.
- **One place, more than one door.** Its address is `/onboarding?tab=prompt`. A line on Set up and a button on every Settings
  tab lead there. Only owners and admins see them. The menu search (Ctrl K) gets its entry with the work on that search.
- **Somebody who is stuck, too** (the owner, the same day: it "should not be only for the first time users - it should also
  help existing users who are fumbling in the console"). The request for a running app starts with `diagnose_setup`: the
  agent says what works, what does not and what to do first, and only then suggests settings. One name for both,
  "Set up or fix with one prompt", and one more door: a quiet line under "Fix these first" on Home.
- **A connected app gets the request for a connected agent**, not the one that installs. It names the app, because one agent
  may reach several, and says how an agent without Mushi Mushi's tools gets connected.
- **A plan that waits still comes first**, in place of the request, and is never replaced unseen.
- **One setting joins the list: `fixes.branch`**, the pattern for fix branch names, checked by the rule Settings uses. Only
  Mushi Mushi's own fix agent reads it, and the plan says so.
- **Turned down:** the language of answers about the code (stored, but nothing reads it), the shortest report text (the web
  button ignores it and the phone kit does not apply it), and holding messages to reporters (a plan could take a person's
  look away).
- **Connecting GitHub, Linear, Slack, Discord or Teams stays with the person.** The block links each one's page.

## Amendment 2026-12-30: Ask Mushi makes the plan too

The owner asked for the setup in Ask Mushi. A person says what they want in the chat and gets the plan in the answer.

- **A setup turn is its own kind of turn** (intent `setup`, on `POST /v1/admin/ask-mushi/messages` only). The console sends
  it when the person types a wish, `/setup`, or presses a suggestion. No other turn has a field for a plan.
- **Text from elsewhere cannot start one.** In that turn the model reads the person's message, the list of settings and how
  they are set. It gets no report, page, mention or earlier answer. Texts somebody wrote into a setting are only named.
  The choices under an ordinary answer come from a model that did read reports, so pressing one never sends a wish.
- **The same path** (`setup-propose.ts`): the check of every value, the key scan, the hourly limit, one approval of kind
  `settings_setup`, the press and the undo. The chat shows the row of the approval page. Asking makes no change.
- **Who may is checked before the model is asked**: an owner or admin of the app on screen, and no agent account.
- **A plan that waits is shown first.** The console names the plan the person has on screen, and only that one is replaced.
  A second wish on top of their own plan keeps its other rows. "Replace it with my wish" keeps none.
- **One short question at most.** What stays with the person (keys, spending, members, merging, automatic fixes, sign-in)
  is named with a link to its page.
- A wish the console does not recognise gets an ordinary answer that points to `/setup`. The search window makes no plan.

## Consequences

- `set_widget_settings` stays: an agent with a write key can still change the button's look directly, without a plan. Its
  description now points to `propose_setup` for more than one change.
- A setting kept outside `project_settings` needs a transaction before it may join the list, or point 4 stops being true.
- The plan holds the person's wish and texts for as long as the approval is kept. Text that looks like a key is refused.
- Both tools are in the `core` and `vibe` starting sets, which grow from 12 to 14 tools. The hosted server cannot turn a
  toolset on mid-session, so on the ordinary address the copied request ended in "change the address and reconnect"
  (live test, 2026-12-29).

On an app that is set up already, words are a change to what is there: what the person does not name stays. The model
never sees the texts and lists somebody wrote, so it says only what to add or take away, and the server puts that
together with the present value. Words to take away that are not there make no plan.
