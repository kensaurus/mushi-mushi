/**
 * FILE: apps/admin/src/components/signal/AgeChips.tsx
 * PURPOSE: ChangeChip: "▲ +3" / "▼ −2" since the last visit, red when worse, green when better
 *          (2026-11-18, moved from ChecksPage into the kit).
 */

export function ChangeChip({ change, testId = 'change-chip' }: { change: { text: string; worse: boolean } | null; testId?: string }) {
  if (!change) return null
  return (
    <span
      className={`shrink-0 text-2xs font-bold tabular-nums ${change.worse ? 'text-danger-foreground' : 'text-ok-foreground'}`}
      title="Change since your last visit"
      data-testid={testId}
    >
      {change.text}
    </span>
  )
}
