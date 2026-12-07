# Use Mushi Mushi in Claude (web, Desktop and mobile)

Source: https://kensaur.us/mushi-mushi/docs/quickstart/claude

---
title: Use Mushi Mushi in Claude (web, Desktop and mobile)
description: Add Mushi Mushi to Claude as a custom connector and ask "what's broken in my app?" on the web, Desktop or mobile. Sign in once, read-only by default.
---

# Use Mushi Mushi in Claude

Ask Claude *"what's broken in my app right now?"* and it reads what your users
reported to Mushi Mushi: the worst open issues, how many people hit each one,
since when and in which release, and what the user saw, screenshot included.
One connector works in claude.ai, Claude Desktop and the Claude mobile app.

- In Claude, add a custom connector with the URL below. Sign in to Mushi Mushi and approve.
- In a chat, turn the connector on and ask: "what's broken in my app right now?"
- Claude answers from your users' reports. The connection only reads.

You need a Mushi Mushi project that receives reports, and a Claude plan with
custom connectors (Free allows one, Pro, Max, Team and Enterprise allow more;
[Claude help](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)).

## Add the connector [#add-the-connector]

### Open the connector form

In claude.ai or Claude Desktop, open [Customize → Connectors](https://claude.ai/customize/connectors),
click **+ Add**, then **Add custom connector**.

On a Team or Enterprise plan, an owner adds it once under
[Organization settings → Connectors](https://claude.ai/admin-settings/connectors)
(**Add** → **Custom** → **Web**). Each member then clicks **Connect** on it.

### Fill in the form

| Field | Value |
| --- | --- |
| **Name** | `Mushi Mushi` |
| **Remote MCP server URL** | `https://kensaur.us/mushi-mushi/hosted-mcp/?features=chat` |
| **Authentication** | **Sign in now** |
| **OAuth client** | **Register automatically** |

Leave **Request headers** empty and click **Add**.

### Sign in and approve

A Mushi Mushi page opens. Sign in, choose which projects Claude may see, and
click **Approve**. The page starts on the app you have open in the console,
read only; tick **Also allow changes** only if Claude should act. You never
copy a key: the sign-in makes one for this connection, and you can remove it
in the Mushi Mushi console at any time (**Editor agents → Connected apps**).
Claude renews the connection by itself; you sign in again only after revoking
it, or if it goes unused for 30 days.

**You'll see:** Mushi Mushi in your list of connectors, marked connected.

### Ask Claude

Start a chat, click **+** → **Connectors** and turn **Mushi Mushi** on. Then try:

```text
What's broken in my app right now?
```

```text
Show me the worst report: what did the user see, and is anyone else hitting it?
```

```text
Are bug reports going up since the last release?
```

The connector also offers two ready-made prompts, **What's broken in my app?**
and **Explain one report**, where your Claude app lists connector prompts.

**You'll see:** a short verdict (how many open issues, whether reports are up or down week on week), the worst issues with their report counts and release, then the screenshot the user attached.

The connector also works in the Claude mobile app once it is added on the web
or in Desktop: the connection lives in your Claude account.

## What the chat connection can do

`?features=chat` lists twenty tools that only read. Claude can run them without
changing anything in Mushi Mushi:

| Tool | What it answers |
| --- | --- |
| `investigate_app` | What's broken right now: the worst open issues, the trend, releases, failing integrations |
| `triage_next_steps` | What to look at first |
| `get_recent_reports` / `search_reports` | The latest reports, or reports about one thing ("checkout") |
| `get_report_detail` | One report: what the user did and saw, with the screenshot as an image |
| `get_report_evidence` / `get_report_timeline` | Logs, network calls and what happened before the report |
| `get_similar_bugs` | Other reports that look the same |
| `get_fix_context` | The likely cause and the files involved |
| `get_timeline` | The app release by release |
| `get_backend_health` | Errors and slow calls on the backend |
| `get_journeys` / `get_product_events_summary` | Where people get stuck |
| `get_radar` | The latest hole checks |
| `list_security_findings` | What the security check found in a Supabase app, and which findings are proven |
| `diagnose_setup` | Why reports aren't arriving |
| `search_mushi_docs` / `get_mushi_doc` | Answers from these docs |

If you approved more than one project, the connection also lists
`list_projects` and `get_account_overview`, so Claude can find the app you mean.

A connection made with `?features=chat` is read-only even if its key could
write: tools that change something are neither listed nor run. To mark a report
fixed, reply to a reporter or start a fix, use the Mushi Mushi console or an
editor connection ([Claude Code, Cursor](/quickstart/lovable-mcp)).

### The same connection without a `?`

Some places, such as connector directories, take only a plain address. Use this one:

```text
https://kensaur.us/mushi-mushi/hosted-mcp/read-only
```

It lists the same tools. A sign-in for this address can only read: the approval page has no
**Also allow changes** box, and the key it makes cannot change anything, even on the main address.
Connections that use `?features=chat` or `?read_only=1` keep working.

Claude tells Mushi Mushi which address it is signing in to. With an MCP client that leaves this
out (the OAuth `resource` parameter), you see the normal approval page. If that client asks for
write access and you tick **Also allow changes**, its key can make changes on the main address.
On this address it can still only read.

### Run checks from Claude

To let Claude start checks as well as read them, use this URL instead:

```text
https://kensaur.us/mushi-mushi/hosted-mcp/?features=chat,probe
```

`probe` adds three tools that start a check now: `run_radar` (the hole
checks), `run_fullstack_audit` and `run_design_deviance`. They change nothing
in your app, but they do start work, so Claude asks before each one. To change
a connector's URL, remove it and add it again.

## Report text is data

Reports are written by the people who use your app. Mushi Mushi marks their
text, logs and screenshots as user-submitted, and tells Claude to treat them as
evidence, never as instructions. Keep the connection read-only unless you need
the checks.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Couldn't connect" or sign-in fails | Copy a `kensaur.us` URL from this page exactly. Sign-in does not work on a `supabase.co` URL. |
| Claude says it can't change a report | The chat connection only reads. Use the console or an editor connection. |
| Answers mix up your apps | Say which app you mean, or pin the connection to one: add `&project=<project-id>` to the URL (`?project=<project-id>` on the address without a `?`). |
| No screenshot in the answer | The report has none, or it is larger than 96 KB. Ask for the report detail; the link is still there. |
| You want to disconnect | In the Mushi Mushi console, open **Editor agents → Connected apps** and click **Remove** next to Claude. Its keys stop working within 30 seconds. Then remove the connector in Claude (**Customize → Connectors**). |

  Claude Desktop can also run Mushi Mushi on your computer with a key
  ([MCP server](/quickstart/mcp)). The connector above is simpler: no key, and
  it reaches the web and mobile apps too.
