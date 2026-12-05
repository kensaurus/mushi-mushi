/**
 * Two apps and three paying accounts with the long names real ones have: the fixture the
 * /credits who-fixes phone tests render (jsdom and real browser).
 */
import type { WhoFixesData } from '../../../lib/whoFixes'

export const WHO_FIXES_PHONE: WhoFixesData = {
  generatedAt: '2026-12-05T05:00:00Z',
  accounts: [
    { id: 'integrations:p1', kind: 'integrations', label: null, keyHint: null, appName: 'help her take photo', spendDown: false, state: 'refused', checkedAt: '2026-12-05T05:00:00Z', checkedLive: true, until: null },
    { id: 'k-team', kind: 'shared', label: 'kenji.sakuramoto team key (shared)', keyHint: null, appName: null, spendDown: false, state: 'works', checkedAt: '2026-12-05T05:00:00Z', checkedLive: true, until: null },
    { id: 'k-app', kind: 'app', label: 'suzu.haruka key for one app', keyHint: null, appName: 'help her take photo', spendDown: true, state: 'works', checkedAt: '2026-12-05T04:00:00Z', checkedLive: false, until: null },
  ],
  apps: [
    {
      projectId: 'p1', name: 'help her take photo', mode: 'on_request', hasRepo: true, cloudAgent: 'cursor_cloud',
      cursor: [
        { accountId: 'integrations:p1', skip: 'refused', fixes: false },
        { accountId: 'k-app', skip: null, fixes: true },
        { accountId: 'k-team', skip: null, fixes: false },
      ],
      cursorFixer: 'k-app', spendDownBy: null, followups: { on: true, accountId: 'k-team' }, ai: null,
    },
    { projectId: 'p3', name: 'Mushi demo (sample data)', mode: 'on_request', hasRepo: false, cloudAgent: 'cursor_cloud', cursor: [], cursorFixer: null, spendDownBy: null, followups: { on: false, accountId: null }, ai: null },
  ],
}
