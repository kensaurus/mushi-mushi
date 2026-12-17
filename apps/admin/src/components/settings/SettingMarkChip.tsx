/**
 * FILE: apps/admin/src/components/settings/SettingMarkChip.tsx
 * PURPOSE: Beside a setting that binds agents: "✓ Set by the owner, verified" or "○ Not verified"
 *          (lib/settingMarks.ts). A chip, the time in its tooltip. Nothing while the marks are not read.
 */

import { settingMarkWords, type SettingMarks } from '../../lib/settingMarks'

export function SettingMarkChip({ marks, keys, className = '' }: { marks: SettingMarks | null | undefined; keys: readonly string[]; className?: string }) {
  const w = settingMarkWords(marks, keys)
  if (!w) return null
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-sm border border-edge-subtle px-1 text-2xs leading-tight ${w.verified ? 'text-ok-foreground' : 'text-fg-secondary'} ${className}`}
      title={w.title}
      data-testid="setting-mark"
      data-verified={w.verified ? 'yes' : 'no'}
    >
      <span aria-hidden>{w.verified ? '✓' : '○'}</span>
      {w.text}
    </span>
  )
}
