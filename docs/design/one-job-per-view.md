# Console pages: one job per view

How a console page (`apps/admin`) is laid out. Follow it when you add or change a page.
The reference is Security: `apps/admin/src/pages/SecurityPage.tsx` and `apps/admin/src/components/security/`.

## Rules

1. **One job per view.** A page with more than one job gets views: `TabbedSubNav`, each with its own URL (`?view=…`). The default view is the job most people come for.
2. **The summary is the navigation.** Every row of a status summary links to the view or page where that part lives, OK rows too.
3. **List, then drawer.** A row says what it is, where it stands, and offers one next action. Detail and decisions open in a drawer. On Bugs the detail opens in a pane beside the list (ADR 0153).
4. **Closed by default.** A disclosure that starts open holds no form and no code. Never put the next action inside a closed one.
5. **Setup is not status.** A page of kind `status` has no form controls except search, filters and row selection. Setup goes to a Settings tab. A short decision goes in a drawer or dialog.
6. **Code is collapsed.** Put it after the thing it is about.
7. **Few requests.** A first load makes at most 12 API calls, the shell's included, and never the same GET twice. Load a view's data when the view opens, unless the summary needs it.
8. **Phones get rows, not squeezed tables.** Below `sm`, a table row becomes a stacked row. Nothing scrolls sideways at 390 px.

## Use these

| For | Use |
|---|---|
| Views | `components/TabbedSubNav.tsx` |
| Status summary | `components/ui/StatusSummary.tsx` (`to` is required on every row) |
| Detail and decisions | `components/Drawer.tsx`, in a file named `…Drawer.tsx`; pad its content with `px-4 py-3` |
| A reason before an action | `components/ConfirmDialog.tsx` |
| Code, SQL, prompts | `components/ui/CodeBlock.tsx` |
| Pick one of two or three | `SegmentedControl` from `components/ui` |
| Fold away | `components/ui/Details.tsx` |
| Main column and aside, one-line rows, a card grid, a centred empty page | `PageColumns`, `ListRows`/`ListRow`, `CardGrid`, `PageEmpty` from `components/ui` (DESIGN-SYSTEM.md "One page layout") |
| What a page is for | `kind` in `lib/navRegistry.ts`: `status`, `list`, `detail`, `settings` or `workspace` |

Do not add a second version of any of these.

## Checks

| Command | Fails when |
|---|---|
| `pnpm check:disclosure-defaults` | a disclosure that starts open holds a form or code |
| `pnpm check:long-code` | a raw `<pre>` shows dynamic text |
| `pnpm check:status-forms` | a page has no `kind`, or a status page renders a form |
| `pnpm check:page-layout` | a view is over 2.5 screens tall at 1440×900 or 4 at 390×900, shows over 20 lines of code, or goes over its request budget. A page's opened state is checked too, and may not scroll sideways. C7: at 1440, a view with two or more parts keeps too little of its ink right of the 60 % line (one left column; see DESIGN-SYSTEM.md "One page layout"). C8: a link, button or field outside a sentence has a hit box under 24 × 24 px. C9: a sentence a person must read (7+ words of a block's own text) is set under 14 px; labels, headers, chips, code and anything marked `data-meta` (a scope line, a timestamp, a unit, a row's name) stay small (ADR 0078) |

Each script lists what is still to do (`KNOWN`, `LAYOUT`, `BUDGET`), with a release and a reason. When you fix a page, lower or remove its line. Do not raise a number to pass.

`check:page-layout` reads the built console (`pnpm --filter @mushi-mushi/admin build`) and measures the pages that have a file in `scripts/page-layout/fixtures/`. When you restructure a page, add its fixture with made-up data only (`example.test` addresses, invented names), and add the clicks that open its detail to `OPENED`.

## Before you open the pull request

- The default view fits, at both widths.
- Every old link to the page still lands in the right place.
- Anything moved to Settings has a link from where it used to be.
- The four checks pass.
