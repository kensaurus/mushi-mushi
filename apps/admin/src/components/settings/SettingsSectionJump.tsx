/**
 * FILE: apps/admin/src/components/settings/SettingsSectionJump.tsx
 * PURPOSE: On a phone, General runs to ~6,100px with every section open. A
 *          sticky "Jump to" select at the top of the tab moves straight to a
 *          section (fresh-eyes 2026-11-18). Hidden from sm up, where the
 *          sections fit a few screens.
 */

import { usePhone } from '../../lib/phone'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'

/** General's sections, in page order (ids set on each SettingsList / card). */
const GENERAL_SECTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'slack', label: 'Bug alerts' },
  { id: 'autofix-mode', label: 'Fixes' },
  { id: 'spend-limits', label: 'Spend limits' },
  // Sentry, the Supabase link, bug sorting, daily limits and the widget line (ADR 0069).
  { id: 'settings-advanced', label: 'Advanced' },
  // Pull request review, verified merge, CI cost and CI policy (SettingsPage's fold).
  { id: 'settings-fixes-ci', label: 'Fixes and CI' },
  // Onboarding emails and the team Slack bot: account-wide (2026-12-01; the help index is on Health).
  { id: SETTINGS_SECTION_IDS.accountWide, label: 'For every app' },
]

export function SettingsSectionJump({ sections = GENERAL_SECTIONS }: { sections?: ReadonlyArray<{ id: string; label: string }> }) {
  // Not only hidden: a hidden one is still the first thing on the tab, and the section after it draws a line.
  if (!usePhone()) return null
  return (
    <div className="sticky top-[var(--under-views,0px)] z-10 -mx-4 border-b border-rule-subtle bg-page px-4 py-1.5 sm:hidden" data-under-views="" data-testid="settings-section-jump">
      <label className="flex items-center gap-2 text-xs text-fg-secondary">
        <span className="shrink-0">Jump to</span>
        <select
          className="min-w-0 flex-1 rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg"
          value=""
          onChange={(e) => {
            const id = e.target.value
            if (!id) return
            document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
        >
          <option value="">Pick a section</option>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
