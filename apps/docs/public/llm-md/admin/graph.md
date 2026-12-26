# Same bug, many reports

Source: https://kensaur.us/mushi-mushi/docs/admin/graph

---
title: Same bug, many reports
description: Same bug, many reports puts reports that read alike together, so you see what is still open, read one bug once and merge groups that are one bug.
---

# Same bug, many reports

**Route:** `/graph` (sidebar: **Catch › Same bug, many reports**; formerly Similar bugs, formerly Bug clusters)

When a new report reads like one you already have, Mushi Mushi puts the two in one group. This page
lists the groups of two or more reports. A group with something open comes first; the ones where
every report is closed are folded under **All closed**.

  A group is a likeness of words, not a proven cause. The page says so, and says when some of the
  reports were closed as the same bug.

---

## The list

Each row has the number of reports, the name of the main one, a small bar, and the same thing in words:

| Words | What it counts |
| --- | --- |
| **open** | Reports nobody has fixed or dismissed yet |
| **being fixed** | Reports with a fix under way |
| **live** or **confirmed** | Reports whose fix is out. It says confirmed once every one of them was checked |
| **dismissed** | Reports closed without a fix |
| **signals** | Guesses of a machine that no person made a bug of. They keep no group open |
| **came back** | Reports that were opened again after they were closed, whatever they are now |

Every number is counted from the reports themselves. Search looks at names, parts and pages, and in
the closed groups too.

## One group

Pick a group to read it beside the list. On a phone it opens alone, with **Back to groups**.

- **Open main report** leads to the report to work on. If the main one is closed, the button leads to the newest open one. A group with nothing open has no button.
- **Where it shows** draws a line to each part and page of your app the reports name.
- **Reports** lists them all, the open ones first.
- **Merge into another group** moves every report into a group you choose. It cannot be undone. Viewers do not see it.

## The map

**Map** shows which groups name the same part or page. It starts with the places several groups name, the ones with something open first;
**All places** adds the rest. Click a group or a place to see only its lines. **Table** says the same
in rows. On a phone the places are a list, each with its groups under it.

If your app lives under a path, such as `example.com/shop`, set its address in
[Settings](/admin/settings). Then `/shop/cart` and `/cart` count as one page.

## Tags and storage

At the foot of the map, for developers: the tags reports carry, and where the graph behind the
[MCP tools](/sdks/mcp-tools) is stored. The graph lives in SQL tables and can be mirrored into the
Apache AGE Postgres extension. To read it by hand, use the [SQL query](/admin/query) page
(`graph_nodes`, `graph_edges`).

---

## API

```bash
GET  /v1/admin/groups
POST /v1/admin/groups/:id/merge
GET  /v1/admin/graph/stats
GET  /v1/admin/graph/nodes
GET  /v1/admin/graph/edges
GET  /v1/admin/graph/blast-radius/:nodeId
```

---

## See also

- [Bugs](/admin/reports): every report, newest first.
- [Rules for your agent](/admin/lessons): rules learned from bugs that repeat.
- [Concepts → Knowledge graph](/concepts/knowledge-graph): the data model behind the graph.
