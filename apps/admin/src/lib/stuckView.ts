/**
 * FILE: apps/admin/src/lib/stuckView.ts
 * PURPOSE: Where every "Stuck N" opens: "What's stuck" on Fix progress, for one
 *          app or every app (components/pipeline/StuckCausesPanel.tsx). Home's
 *          release stations and the All apps table link here, so a stuck count
 *          lands on its causes and their one-click fixes (live walk 2026-12-01).
 *
 * The canonical address, not the retired /pipeline route: the redirect from /pipeline set the hub's
 * `view=pipeline` over the link's own `view=stuck` and dropped `#whats-stuck`, so "See what is
 * stuck" landed at the top of Fix progress (console walk r8, 2026-12-11, #48).
 *
 * No imports: the projects and Home code import it without the pipeline client.
 */

export function stuckViewHref(projectId: string | null): string {
  return projectId ? `/fixes?view=pipeline&project=${encodeURIComponent(projectId)}#whats-stuck` : '/fixes?view=pipeline#whats-stuck'
}
