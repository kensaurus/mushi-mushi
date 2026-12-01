/**
 * FILE: apps/admin/src/lib/stuckView.ts
 * PURPOSE: Where every "Stuck N" opens: "What's stuck" on Fix progress, for one
 *          app or every app (components/pipeline/StuckCausesPanel.tsx). Home's
 *          release stations and the All apps table link here, so a stuck count
 *          lands on its causes and their one-click fixes (live walk 2026-12-01).
 *
 * No imports: the projects and Home code import it without the pipeline client.
 */

export function stuckViewHref(projectId: string | null): string {
  return projectId ? `/pipeline?project=${encodeURIComponent(projectId)}&view=stuck#whats-stuck` : '/pipeline?view=stuck#whats-stuck'
}
