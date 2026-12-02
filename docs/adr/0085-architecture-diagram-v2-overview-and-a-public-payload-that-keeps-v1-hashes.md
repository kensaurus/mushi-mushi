# 0085. Architecture diagram v2: a nine-group overview, and a public payload that keeps v1 hashes

Status: Accepted 2026-12-02 (owner approved the Mushi research plan, "All of
it", item B4; recorded by the implementing agent at the team lead's request).
Date: 2026-12-02

Related: ADR [0017](0017-strike-the-plan-019-020-sequencing-gate.md) §2.4 (the
public diagram page is opt-in per repo), Plan 020 §10.3.3 (the crawlable
page). Code:
`_shared/repo-diagram.ts` (`DIAGRAM_PROMPT_VERSION`, `MAX_DIAGRAM_GROUPS`,
`MAX_NODES_PER_GROUP`, `layoutOverview`, `canReuseDiagram`,
`publicDiagramPayload`, `publicPayloadHash`, `publicationOutdated`),
`_shared/public-diagram-page.ts` (static HTML and Markdown twin),
`api/routes/repo-diagram.ts` (Draw), `apps/docs/lib/public-diagram.ts` and
`apps/docs/app/r/PublicDiagramClient.tsx` (interactive view),
`apps/admin/src/lib/repoUnderstanding.ts` and
`components/explore/ExploreDiagramCanvas.tsx` (console). Tests:
`repo-diagram.test.ts`, `public-diagram-page.test.ts`,
`apps/docs/lib/public-diagram.test.ts`, `diagramOverview.test.ts`,
`ExploreDiagramCanvas.test.tsx`.

## Context

A version 1 diagram is one picture of up to 40 components and 80 edges in
model-chosen groups. Nobody read it: forty boxes at once is a wall, and the
groups had no upper bound.

The picture is also public. An owner can publish it as a static page, a
Markdown twin and an interactive view on the docs site. Consent binds to the
SHA-256 of the exact public payload. `publicationOutdated` compares that hash
with the latest diagram to tell the owner their page is stale. Any change to
the payload's bytes therefore reaches every page published before it.

## Decision

1. **Version 2 is an overview that opens into groups.**
   - At most nine groups. "other" counts toward the nine; when the model's
     components need it, the smallest group folds into it.
   - At most nine components per group. The 40-component and 80-edge caps
     stay.
   - The prompt states these limits. `DIAGRAM_PROMPT_VERSION = 2` is stored in
     the row as `stats.prompt_version`; a row without it is version 1.
2. **Layout is code.** The server lays out the overview: one box per group,
   with the calls between two groups summed into one counted edge. It also
   lays out one picture per group, with orthogonal edges. The model only
   names components, groups and calls.
3. **The public payload grows by one optional key, always last.**
   - A version 2 row adds
     `overview: { v: 2, boxes[{id,x,y,w,h,nodes}], edges[{from,to,count}], detail[{group,w,h,nodes[{id,x,y}]}] }`
     after every version 1 key.
   - A version 1 row produces the same payload byte for byte, with no
     `overview` key. Its hash is unchanged, so no published page reads as
     outdated because of this release.
   - The overview carries only ids, geometry and counts, so it shows nothing
     the version 1 payload did not. The console accents the group with the
     most open reports, but that count comes from the overlay and never
     enters the payload.
4. **The prompt version is part of the cache key.**
   - Draw returns the stored same-commit row only when that row was drawn by
     the current prompt and the person did not ask for a redraw
     (`canReuseDiagram`). A version 1 row is therefore redrawn once, on its
     next Draw.
   - A redraw upserts the same row with a new graph, so its payload hash
     changes and a published page reads as outdated until the owner
     republishes. Consent never carries over to a picture the owner has not
     seen.
5. **Every renderer reads both versions.**
   - The static page shows the overview as an accessible SVG (`role="img"`,
     a title and a description) whose boxes link to one section per group.
     It works without JavaScript.
   - The interactive docs view and the console show the overview with step
     edges, open a group on click, and offer an "All groups" crumb.
   - All three draw version 1 as one picture, as before.

## Consequences

- A published page stays on version 1 until its owner redraws and
  republishes. Nothing upgrades it silently.
- Readers of the public payload must treat `overview` as optional. Future
  fields follow the same rule: optional, omitted when absent and appended
  last, or every published hash moves.
- Draw calls the model once more per repo whose stored diagram predates
  version 2, and only when someone presses Draw.

## Rejected

- **Rewriting stored version 1 rows into version 2 without a model call.**
  Version 1 groups can exceed nine and were never chosen to be read one at a
  time. A rewrite would also change published hashes behind the owner's back.
- **A top-level `version` field in the payload.** It would change every
  version 1 payload, and so mark every published page outdated.
- **Grouping a version 1 diagram on the client.** The console and the public
  page would show different pictures of the same diagram.
- **Re-asking every owner for consent under a new hash scheme.** It costs
  each owner a step for no change in what their page shows.
