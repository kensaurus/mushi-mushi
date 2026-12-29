# Code map

Source: https://kensaur.us/mushi-mushi/docs/admin/explore

---
title: Code map
description: The Code map page in the Mushi Mushi console is a visual, searchable map of your indexed source files, with architectural layers, imports and search by meaning.
---

# Code map

**Route:** `/explore` (sidebar: **Fix › Code map**; also called Codebase Atlas. It is optional and shown by default: hide it under **Settings → Display & sidebar → Choose sidebar pages**)

The Code map page in Mushi Mushi turns the raw indexed source files into a visual, navigable map of how your project is architecturally structured. It is the fastest way to answer "where does X live?", "what imports what?", and "which layer handles this concern?" — without opening your editor.

  **Prerequisite:** Most of the page requires codebase indexing. **Copy digest** and **Map → Diagram** only need a connected GitHub repo. Turn indexing on in the **Codebase indexing** card on [Integrations](/admin/integrations) (`/integrations/config`). Without a connected repo, upload your code with `mushi index <path>` instead (see [below](#or-upload-a-local-folder)). A sweep fills the index in batches up to your plan's file limit (see [below](#how-much-of-a-large-repo-is-indexed)).

---

## Tab groups

The page has five groups (URL `?tab=`):

| Group | Views | Purpose |
|------|------|---------|
| **Summary** | Summary | Index health, file counts, last index attempt and error |
| **Understand** | Ask · Tour · Domains · Knowledge | Chat with citations, guided walkthrough, business domains, wiki/docs knowledge merged into Ask |
| **Map** | Bugs · Layers · Graph · Diagram | Where the open bugs are, the code by layer, and an AI architecture diagram (detailed below). The page opens on **Bugs** once any file is stored |
| **Search** | Search | Semantic search (detailed below) |
| **Index** | Index | Indexer debug: repo, webhook, embedding coverage, last error |

MCP equivalents: `ask_codebase`, `get_file_summary`, `get_codebase_tour`, `search_codebase`, `get_codebase_domains`, `analyze_codebase_impact`, `analyze_wiki_knowledge`, `get_repo_digest` (on the default feature set; needs no index).

---

## Copy digest

**Copy digest** (top of the page) copies your repo as one paste for an AI chat or coding agent: the folder tree plus the most useful files, in this order — README, manifests (`package.json`, …), entry points, source, then tests. Pick a size first; the digest stops at that many tokens (an estimate: characters ÷ 4) and says what it left out.

- It reads GitHub at one commit and names the commit, so the paste matches a real version of your code.
- Real env files (`.env`, `.env.local`, `.env.production`), private keys and similar files are never included. Env templates such as `.env.example` are included, because they explain the setup. Any file that looks like it holds a secret, templates too, is replaced with a notice.
- On a bug report, **Copy code for this bug** puts the bug's files first: files from its stack trace, files earlier fixes changed, related code from the index, then the files that import them.

The same digest is the MCP tool `get_repo_digest`, on the default tool set.

---

## Map views

### Diagram

An AI drawing of the main parts of your app and how they connect. Mushi Mushi reads the repo on GitHub at the latest commit and asks the AI for the parts, their folders or files, and the links between them. Then Mushi Mushi checks every path against the real repo: a path that does not exist is removed and the part is marked, so a made-up file never becomes a link.

- **Draw diagram** costs one AI call. Diagrams are stored per commit and never redrawn on their own, not even on a push: that would spend an AI call on commits that change nothing, and a public page must only show what you previewed. **Update to latest commit** draws only when there is a new commit; **Redraw** asks the AI again.
- The diagram opens on at most nine groups (the smallest ones fold into **Other**), with arrows that count the calls between them. Click a group to see its parts; **All groups** goes back. The group with the most open bug reports gets a red edge. Diagrams drawn before 2 December 2026 stay one picture until you redraw them.
- Click a part to read what it does and open its folder or file on GitHub at that commit.
- Badges on each part count its open bug reports and its code findings from the last 30 days. Click the part to list them: reports open their detail page, findings open the file and line on GitHub. A report lands on a part through its stack trace or the files its fixes changed; reports and findings in files no part covers are counted under the diagram.
- **Public page** (optional, owner or admin): share the diagram at `kensaur.us/mushi-mushi/r/<owner>/<repo>`. The preview shows exactly what becomes public: part names, descriptions and paths, never file contents. A private repo needs you to tick a consent box first. The page shows the commit it was drawn from, keeps showing that drawing until you publish again, and **Unpublish** removes it. Visitors can report a wrong or unwanted diagram privately: the report goes to Mushi Mushi's own inbox, never to a public issue. Once live, the card gives you a README badge to copy and a Markdown copy of the page for AI agents. Search engines index the page.
- **From your editor:** the MCP tool `get_repo_diagram` returns the latest diagram; pass `overlay: true` to also get the open reports and findings on each part. It reads the stored drawing and never draws a new one.
- **With an API key:** the preview, publish and unpublish routes take a key with `mcp:read` (preview) or `mcp:write` (publish, unpublish) as well as the console session. A key can publish a public repo's diagram. A private repo's diagram can only be published from the console, because the consent box is a person reading the preview.

### Bugs

Where the bugs are. The line at the top names the folder with the most open bugs; its button opens that folder, then the file with the most, then the bugs of that file.

Below it every folder and file is a box: its size is its lines of code, its colour the number of open bug reports that point inside it (grey for none, darker red for more). A big folder shows its own files and folders inside.

- A report points at a file through its stack trace (matched onto your indexed files by whole folder names, so `lib/price.ts` matches `apps/web/lib/price.ts` but not `lib/myprice.ts`) and through the files its fixes changed. A report counts once per box, however many of its files sit inside.
- Click a folder to open it; the path above the map goes back. A folder that holds only one folder opens straight through. Past 60 boxes, the smallest fold into one striped **smaller files** box, which has no colour of its own.
- **Files with the most bugs** lists the files in the open folder with the most open reports, then fix attempts and code findings from the last 90 days. Click a file to list its open reports and open it on GitHub.
- Reports whose stack trace names no indexed file (a browser extension, a vendor bundle) are counted above the map as "more open bugs on no file".
- Needs codebase indexing; sizes come from the analyzed file graph, or from the index itself before the first analysis.

### Graph

A ReactFlow canvas laid out in deterministic swimlane columns (one column per architectural layer), with every file as a node coloured by layer. Nodes are freely draggable within the canvas:

| Layer | Colour | What lands here |
|-------|--------|-----------------|
| UI | Blue | `app/`, `pages/`, `components/`, `.tsx` / `.jsx` files |
| Library | Green | `lib/`, `utils/`, `hooks/`, `shared/`, `common/` |
| Backend | Red/Amber | `server/`, `api/`, `supabase/functions/`, `routes/` |
| Tests | Purple | `tests/`, `__tests__/`, `.test.ts`, `.spec.ts` files |
| Config | Muted blue | `config/`, `.github/`, `.json`, `.yaml`, `.toml` files |
| Other | Grey | Everything else |

Each node chip shows:
- **Left accent bar** in the layer colour
- **Filename** truncated to fit
- **File extension badge** (`.tsx`, `.ts`, `.py`, …)
- **Directory context** (last two path segments) below the filename

Import edges are drawn as directed arrows. Hover a node for its full path tooltip. Click a node to open the **detail panel** on the right.

**Controls:**
- Drag — pan the canvas
- Scroll — zoom in/out
- Layer legend (bottom-left) — expands to show counts and a proportional fill bar per layer
- File/edge counter badge (top-left)
- Zoom in / Zoom out / Fit view (bottom-right)

### Layers

A horizontal Sankey flow that groups files left-to-right: **UI → Library → Backend → Tests → Config → Other**.

Each column shows:
- Layer name and file count in the layer's colour
- A proportional fill bar (wider = more files relative to the largest column)
- **Hub node** — the file with the highest import degree in that column (most-imported or most-importing)
- File cards with filename, `.ext` badge, and line count

Import edges are drawn as bezier curves with directional arrows between columns. This makes cross-layer dependencies immediately obvious.

Click any file card to open the detail panel below the lane.

### Search

Semantic search over vector embeddings. Type a natural-language description of what you're looking for — the search finds the most relevant files and symbols ranked by cosine similarity.

**Layer filter tabs** appear after a search to narrow results to a single architectural layer (e.g. "Tests only" or "Backend only"). Click the layer chip, or click **All** to clear the filter.

Each result shows:
- Symbol or filename in monospace
- Layer badge
- File path
- A **colour-coded similarity bar** (green ≥ 70%, amber ≥ 50%, red below 50%)
- Content preview (first 240 characters of the indexed content)

Click a result to open the detail panel. Click the panel's **View in graph** button to switch to Graph view with that file selected.

---

## The detail panel

Clicking any node (in any view) opens a detail panel with:

| Field | Description |
|-------|-------------|
| Layer badge | Architectural layer with colour highlight |
| Extension badge | File type (`.tsx`, `.ts`, `.py`, …) |
| Line count | Total lines in the file or symbol |
| Filename / Symbol name | Large heading |
| File path | Full path with **Copy** button |
| Language | Detected language from the indexer |
| Lines | Start–end line range |
| Node type | `code_file` or `code_symbol` |
| Preview | Content with line numbers, starting from `line_start` |
| View in graph | Switches to the Graph tab with this file selected |
| Bug reports | Opens `/reports?component=<stem>` to see Mushi Mushi reports filed against this file |

---

## Layer filter chips

The **Filter:** row above Map views lets you narrow Graph, Layers, and Search simultaneously. Click `64 Tests` and the graph shows only test nodes and their inter-test edges, the Layers lane collapses to just the Tests column, and Search results are pre-scoped to Tests.

Click the chip again (or **Clear**) to restore the full view.

On a phone, the chips, the filename box and **Diff impact** sit under one **Filters** row above the map, next to the node and edge counts, so the map starts higher on the screen. The row shows **on** while a filter narrows the map.

---

## Node and edge counter

Above the graph, a counter such as `64/115 nodes · 80/210 edges` shows how many nodes and edges the current filters leave visible, out of the total.

---

## Density toggle

Switch between **Files** (one node per file) and **Symbols** (one node per exported function, class, or constant). Symbol mode gives a much denser graph suited for large codebases where you want to trace a specific function's callers.

---

## Indexing

### Turn on indexing for the connected repo

On [Integrations](/admin/integrations) (`/integrations/config`), the **Codebase indexing** card turns indexing on for the app's GitHub repo and starts a sweep at once. With the Mushi Mushi GitHub App installed, each `push` re-indexes the changed files. A push that changes more than 100 files is finished by the sweeps that follow.

### Or upload a local folder

Without GitHub, or for a private repo the GitHub App cannot read, install the CLI and upload a folder:

```bash
npm install -g @mushi-mushi/cli
mushi index ./src            # add --dry-run to list files first
```

`mushi index <path>` uses the project and key saved by `mushi login` / `mushi init`, walks the folder (skipping `node_modules`, `.git`, `dist`, `build`, `.next`, `.turbo` and `coverage`), and uploads `.ts`, `.tsx`, `.js`, `.jsx`, `.py`, `.go` and `.rs` files under 500 KB. `--language ts` limits it to one language. From version 0.54.0 of the CLI, paths are stored from the top folder of the git repo, whichever folder you name; outside a git repo they start at that folder, and the command says so. The skipped folders are read when you name one yourself, as in `mushi index ./build`. If you sent files with an older version, name the same folder again: in an app without a connected repo, each file's old entry goes when the file is sent under its new path.

Uploaded files are enough for diagnoses, fix prompts and this whole page, except **Diagram**, **Analyze** and the **Last push** button of **Diff impact**, which need the connected repo. The next diagnosis reads them; the command's last line says so. To draft a fix, connect GitHub too. An upload is a copy of that moment: run the command again after bigger changes. Only code that changed is embedded again, and a function you removed from a file leaves the index. A file you delete from your project stays in it.

An upload is taken only while the index, connected repos included, is under the plan's limit: 300 files on Free, 1,500 on Builder, 5,000 on Studio. When the index is full, new files are not taken, files it already holds are still updated, and the command says how many were taken and how many were not. On your own server, `MUSHI_REPO_INDEX_SWEEP_FILE_CAP` sets the limit.

If somebody turned indexing off for the app's connected repo, uploaded files are stored but not read, and the command says that.

That switch means the same in every app: diagnoses, **Ask**, **Tour**, **Domains** and file explanations do not read the code of a repo whose indexing is off, and a fix does not use its stored code. A fix that Mushi Mushi drafts still reads the files it may change straight from GitHub. The bug page and `mushi doctor` name the switch as the reason. The map and **Search** still show what was stored earlier. In an app with several repos only the files of that repo are left out.

The upload and search by meaning need an OpenAI key, the app's own or the server's; search by name needs none.

Connected with a Personal Access Token instead of the App? Add a repo webhook in GitHub (**Settings → Webhooks**). Point it at the URL the Codebase indexing card shows (your API endpoint plus `/v1/webhooks/github`). Use content type `application/json` and the webhook secret the card revealed, and tick **Pushes** and **Check runs**. Each push to the default branch then re-indexes the changed files.

### How much of a large repo is indexed

Your plan sets how many files the index may hold: 300 on the free plan, and more on paid plans. A sweep looks at every repo once a day and compares each file with the version in the index. It reads only files that differ: first the ones named in open error stack traces, then changed files, then new ones, your application source before tests and docs. While files are left over, it goes on every 10 minutes until the whole repo or the plan limit is covered.

The Codebase indexing card shows coverage in files, for example `1,500 of 4,700 files`, in one of four states:

- **all**: every indexable file is in the index.
- **still filling**: later sweeps will add more files.
- **plan limit**: the limit is reached. Diagnoses and fixes only see the indexed files. With 90% of the files or more in the index, the code map counts as ready and says how many it leaves out. A path filter limits the sweep, and the count, to the directories that matter.
- **stuck**: the last sweep could not add a file, for example because GitHub kept refusing a file or the embedding API kept rejecting it. The card shows the error. The sweep retries daily instead of hourly.

The path filter is the repo's `path_globs`, the same globs the fix worker uses to pick its target files. They limit indexing too: a sweep indexes only matching files, and removes files a narrowed filter no longer matches from the index (unless the project indexes more than one repo, since they share one index). `**/` also matches the repo root, so `**/*.ts` includes `index.ts` and `src/**/*.ts` includes `src/a.ts`. If you set globs on a repo only to route fixes, check that they cover the code you want diagnoses to see.

Files that left the repo leave the index with the next sweep, and so do functions that were removed from a file. If more than 50 files and more than 30% of an app's index would leave at once, none do, because a wrong branch or path filter looks the same. Files you sent with `mushi index` stay. Files you sent before the update of December 2026 have no mark yet: send them once more after the update, or they can leave too.

"Last sweep" counts partial sweeps too. A partial sweep is never shown as a complete index. Pushes count against the plan limit as well: a push re-indexes files already in the index, and adds new files only while the index is under the limit.

  The sweep reads files from GitHub, so only committed files are indexed. To keep generated or vendored folders out, set the repo's path filter (**Path filter (advanced, optional)** on the Codebase indexing card).

---

## What the search understands

The semantic search uses the same embeddings that power RAG-augmented bug review and fix suggestions. It understands:

- **Concepts**: "authentication and session handling", "rate limiting", "error boundary"
- **Patterns**: "component that wraps children with a loading state", "hook that fetches paginated data"
- **Behaviour**: "where payment processing happens", "what sends the push notification"
- **Cross-language**: works across TypeScript, Python, Go, Swift, Kotlin, and any other language with indexed content

It does **not** understand:

- Exact symbol names (use your editor's Go-to-symbol for that)
- Regex or glob patterns
- File system structure queries ("all files in `src/screens/`") — use the Graph or Layers view instead

---

## API reference

The Explore page is backed by these project-scoped REST endpoints:

### `GET /v1/admin/projects/:id/codebase/explore`

Returns the full graph payload.

**Query parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `symbols` | `0` \| `1` | When `1`, returns symbol-level nodes instead of file-level |

**Response:**

```jsonc
{
  "nodes": [
    {
      "id": "uuid",
      "node_type": "code_file",
      "label": "auth-guard.tsx",
      "metadata": {
        "file_path": "components/auth-guard.tsx",
        "symbol_name": null,
        "signature": null,
        "line_start": 1,
        "line_end": 142,
        "language": "tsx",
        "layer": "ui",
        "content_preview": "export function AuthGuard({ children, ..."
      }
    }
  ],
  "edges": [
    {
      "id": "uuid",
      "source_node_id": "uuid",
      "target_node_id": "uuid",
      "edge_type": "imports",
      "weight": 1
    }
  ],
  "layers": { "ui": 12, "lib": 3, "test": 64, "other": 36 },
  "total_files": 115
}
```

Once the analyze worker has stored a file graph (graph version 1.1.0 or later), file mode (no `symbols=1`) returns every indexed file in a compact form instead. `nodes` and `edges` are then empty, and file node ids are paths:

```jsonc
{
  "nodes": [],
  "edges": [],
  "file_graph": {
    "paths": ["components/auth-guard.tsx", "lib/session.ts"],
    "lines": [142, 60],
    "edges": [0, 1],            // index pairs into paths: importer, imported
    "layer": ["ui", "lib"]
  },
  "layers": { "ui": 1, "lib": 1 },
  "total_files": 2,
  "graph_source": "file_graph"
}
```

### `POST /v1/admin/projects/:id/codebase/search`

Semantic search over vector embeddings.

**Body:**

```jsonc
{
  "query": "authentication logic",
  "k": 20
}
```

**Response:**

```jsonc
{
  "results": [
    {
      "id": "uuid",
      "file_path": "components/auth-guard.tsx",
      "symbol_name": "AuthGuard",
      "signature": null,
      "line_start": 1,
      "line_end": 142,
      "content_preview": "export function AuthGuard...",
      "layer": "ui",
      "similarity": 0.87
    }
  ],
  "query": "authentication logic"
}
```

Similarity scores range from 0 to 1. Scores above 0.7 are usually highly relevant. Below 0.3 is coincidental overlap.

### `GET /v1/admin/projects/:id/codebase/heat`

The data behind **Map → Bugs**. Read-only: no GitHub call and no AI. Arrays are parallel: index `i` of `lines`, `reports`, `fixes` and `findings` belongs to `paths[i]`.

```json
{
  "paths": ["apps/web/lib/price.ts", "apps/web/pages/Cart.tsx"],
  "lines": [120, 300],
  "reports": [1, 2],
  "fixes": [0, 1],
  "findings": [0, 3],
  "report_list": [{ "id": "uuid", "summary": "Cart total is wrong", "severity": "high", "status": "new", "paths": [0, 1] }],
  "unplaced_reports": 4,
  "source": "file_graph",
  "partial": false,
  "window_days": 90,
  "considered": { "reports": 7, "fixes": 1, "findings": 3 }
}
```

`reports` counts open reports (not fixed, resolved, verified or dismissed; the newest 500). `fixes` and `findings` cover the last `window_days`. `source` is `index_rows` before the first analysis, when line counts come from the index; `partial` is then `true` if the index was too large to read in full (over 100,000 rows).

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| "Codebase not indexed yet" | No files in `project_codebase_files` | Turn on the Codebase indexing card, or run `mushi index <path>` |
| Most files show as "Other" | Files are in non-standard directories | Narrow the repo's path filter to your source folders; re-index |
| 0 import edges | The graph predates alias resolution, or the aliases are not `@/`, `~/` or a workspace package name | Run **Analyze** once; imports through `@/`, `~/`, workspace packages and re-exports count after it |
| Search returns no results | Missing OpenAI key for embeddings | **Settings → AI keys** → add an OpenAI key |
| Slow graph render | Very large project (1,000+ files) | Graph starts on folders; open only the ones you need, or switch to Layers view |
