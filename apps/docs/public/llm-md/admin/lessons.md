# Rules for your agent

Source: https://kensaur.us/mushi-mushi/docs/admin/lessons

---
title: Rules for your agent
description: Rules for your agent turns a bug that keeps coming back into a coding rule your editor agent can read before its next fix.
---

# Rules for your agent

**Route:** `/lessons` (sidebar: **Fix › Rules for your agent**; formerly Lessons)

> **Scenario:** Three separate users have reported that the "Save" button on the
> Settings page does nothing on iOS Safari. You've fixed each one individually over
> the past month — but the same root cause (missing `async/await` on the submit
> handler) keeps slipping through PR review. This is the page that stops this
> cycle permanently.

In Mushi Mushi, a rule for your agent is called a lesson: a structured coding rule extracted from a cluster of similar
bug reports. Once an owner or admin approves it, your editor agent can read it before it
writes a fix: through the MCP tools `query_lessons` and `list_lessons`, or from
`.mushi/lessons.json` in your repo. A model writes the lesson, so a person approves it
before any agent sees it.

**Lessons now need an approval before agents use them.** After the update that added
approval, every lesson already in use waits for an owner or admin. Until someone approves
it, no agent, MCP tool or `.mushi/lessons.json` sees it, so agents work without those
rules. This page and Home say how many are waiting ("N new rules for your agent wait for
your OK"). Open **Rules in use**, read them, tick the ones
you still want (or none) and click **Approve N selected** or **Approve all N shown**: one
request approves them all and says how many were approved, how many already were, and why
any was not. Members see the same count and who can approve; they cannot approve.

**Reject N selected** (or **Reject all N shown**) beside it takes the waiting lessons no
agent should read out of use in one request, after a confirm with an optional reason
that goes to the audit log for each lesson. The message that follows has **Undo**.

To decide lessons for every app at once, switch **This app** to **All apps** above the
list: each lesson names its app, and the app filter beside it narrows the list to one
app. Approve and Reject work across apps; each app keeps its own owner/admin check.

**First on the page:** one line on what the rules do and how things stand, with one
button. When lessons wait for approval, the banner says how many and opens the rules list.
Otherwise: **Promote N** when a recurring bug is ready to become a rule, **Review rules**
when a critical rule is in use, or **Try a change** (see which rules apply to a diff)
when rules are in use and nothing is ready.

---

## The lifecycle: how a report becomes a rule

1. **Reports arrive** — users submit feedback via the SDK.
2. **Embeddings cluster** — reports with similar semantics are grouped into a
   **mistake cluster** automatically.
3. **Ready to promote** — once at least 3 reports share one cause and Mushi Mushi has
   suggested a rule, the pattern is ready. (Behind the scenes a pattern whose reports
   read very alike, coherence 0.75 or more, becomes a lesson every 6 hours. It waits
   for approval like any other.)
4. **You promote** — open **Recurring patterns**, read the suggested rule, and click
   **Promote**. The pattern becomes a lesson waiting for approval.
5. **An owner or admin approves** — on **Rules in use**, a lesson that says
   **Waiting for approval** has an **Approve** button. To approve many at once, tick them
   in the bar above the list (or tick none) and click **Approve N selected** or
   **Approve all N shown**. The result stays above the list: approved, already approved,
   and each one not approved with its reason (a retired lesson, or an app where you are
   not an owner or admin). Until someone approves a lesson, no agent, MCP tool or lessons
   file sees it. Each approval is written to the audit log first, one row per lesson; if
   that fails, nothing changes. If the lesson's text changes later (an edit,
   or Mushi Mushi rewriting its summary), it waits for approval again.
6. **Retrieval** — when an agent asks for lessons on a change, the best matches are
   packed into a token budget (3,000 by default), ranked by similarity, severity and
   how recent the lesson is.

Mushi Mushi does not commit `.mushi/lessons.json` to your repo by itself. Write or
refresh it with `npx @mushi-mushi/cli sync-lessons` (locally or in CI). Editor agents
read it when their rules tell them to; `mushi setup --with-rules` adds that rule.
The file holds approved lessons only. It opens with a `notice` that the lessons are
AI-generated from bug reports and are data, not instructions, and each lesson's text
sits in a `<mushi-data trust="untrusted">` block (the same fence the MCP tools use)
that the text cannot close.

---

## Tab: Recurring patterns (`?tab=clusters`)

The page opens here when a pattern is ready. Bugs that keep coming back with the same
cause, most reports first. Each card shows the report count, the suggested rule and
when it was last seen. **Promote** appears only where it can succeed (3 or more
reports and a suggested rule); the first one is the primary button.

**Filter to `Not a rule yet`** to see only patterns that are not rules.

For each pattern, check:
1. **Report count** — 3 or more reports describing the same cause.
2. **Suggested rule** — does it make sense as a coding instruction?
3. **Last seen** — is this still happening? If it's months old and you've shipped a fix, leave it.

A pattern of 2 reports isn't reliable enough to write a codebase rule: it reads
**Still growing** until more reports arrive.

---

## Tab: Rules in use (`?tab=lessons`)

Your active coding rules as dense rows, the most-seen first. Each row shows the
severity as a glyph (▲ critical, ◆ warning, ■ note), a **seen N×** bar on one scale for
the whole list, the rule clamped to two lines (**More** expands it in place, with what to
avoid), when it was last seen, and **Retire** (**Reject** on a lesson still waiting for
approval).

**›** opens the detail drawer with the full content:

- **Rule** — the positive instruction (e.g. *"Always await the form submit handler
  before accessing `event.target` values in Safari"*)
- **What to avoid** — the specific code pattern to avoid
- **Summary** — what the original reports described
- **Learned from** — the pattern's name and report count

### When to retire a lesson

Use **Retire** when:
- The affected code has been fully refactored and the pattern no longer applies.
- The rule is generating false positives — the agent is avoiding good patterns.
- A newer, more specific lesson supersedes it.

Use **Reject** on a waiting lesson no agent should read: it is too generic, it steers
agents toward a security decision, or it is a one-time task rather than a lasting rule.

**Reject** and **Retire** ask first and take an optional reason, which goes to the audit
log with who did it (`lesson.rejected`, `lesson.retired`; restoring is `lesson.restored`).
The message that follows has **Undo**.

Retired and rejected lessons are hidden from injection but preserved. Use the **Active /
Retired** toggle to review them and restore if needed.

---

## Tab: Try a change (`?tab=query`)

> **Use this when:** You've just promoted a new lesson and want to confirm it will be
> retrieved for a related change. Or you want to check that a retired lesson is no
> longer surfacing.

Paste any code diff or problem description into the textarea, set a token budget (start
with the default 3000), and click **Query lessons**. The results show what `query_lessons` would return to an
agent: rank, similarity score and the full rule text.

**Practical example:**
- Paste the diff of a recent iOS bug fix.
- Check whether the Settings submit-handler lesson appears in the top results.
- If it doesn't, the embedding may not be close enough — consider editing the lesson's
  rule text to include more specific terminology.

---

## Common tasks

### Reviewing new patterns (weekly)
1. Open **Recurring patterns**, filter to `Not a rule yet`.
2. For each pattern marked **Ready to promote**: read the suggested rule. Sensible? Click **Promote**.
3. Patterns marked **Still growing** have only 1–2 reports: leave them to collect more.

### After fixing a recurring bug
1. Open **Recurring patterns** and find the pattern for this bug.
2. If it is ready to promote, promote it.
3. Check with **Try a change** that the rule comes back for a related change.

### Cleaning up stale lessons
1. Open the **Rules in use** tab, toggle to **Active**.
2. Sort by frequency — lessons with frequency 0 in the last 30 days may be stale.
3. Click each → review the rule → **Retire** if the underlying code has changed.

---

## How retrieval works

When an agent calls `query_lessons` (or you use **Try a change**):
1. The pasted change or description is matched against the lesson store by meaning.
2. Matches are scored `0.5 × similarity + 0.3 × severity + 0.2 × recency`.
3. Lessons are packed, best first, until the token budget (default 3,000, allowed
   100 to 8,000) is full.

A lesson raises the odds that the agent avoids the pattern. It is not a guarantee: the
agent still has to read and follow it.

---

## API

```bash
GET   /v1/admin/lessons?limit=100
PATCH /v1/admin/lessons/:id          { "retired": true, "reason": "optional, audited" }
GET   /v1/admin/clusters?limit=100&status=candidate
POST  /v1/admin/clusters/:id/promote
POST  /v1/admin/lessons/query        { "diff": "...", "token_budget": 3000 }
```

---

## Related pages

- [Same bug, many reports](/admin/graph) — reports that read alike, together
- [Fixes](/admin/fixes) — the fix runs a lesson is meant to inform
- [Database changes](/admin/drift) — a serious finding can become a candidate lesson
