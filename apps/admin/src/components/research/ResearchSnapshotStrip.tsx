/**
 * FILE: ResearchSnapshotStrip.tsx
 * PURPOSE: What keeps Research from searching, in one line with the button that settles it. Nothing when the
 *          search works: then the search box leads the page.
 */

import { Btn, PageStatus } from '../ui'
import type { ResearchStats } from './ResearchStatsTypes'

/** The key's row in Settings → AI keys: it is added, repaired and tested there. */
const KEY = '/settings?tab=byok#key-firecrawl'

/** Null when web search works. */
export function researchFault(stats: ResearchStats): { sentence: string; tone: 'warn' | 'danger'; button: string } | null {
  if (stats.topPriority === 'firecrawl_auth_failed') return { sentence: 'Firecrawl rejected your key, so nothing can be searched.', tone: 'danger', button: 'Open the key' }
  if (stats.topPriority === 'firecrawl_error') return { sentence: 'The last test of your Firecrawl key failed, so nothing can be searched.', tone: 'danger', button: 'Open the key' }
  if (stats.topPriority === 'firecrawl_untested') return { sentence: 'Your Firecrawl key is saved but not tested yet.', tone: 'warn', button: 'Test the key' }
  if (stats.topPriority === 'firecrawl_not_configured' || !stats.firecrawlReady) return { sentence: 'Research searches the web with your own Firecrawl key, and there is none yet.', tone: 'warn', button: 'Add a Firecrawl key' }
  return null
}

export function ResearchSnapshotStrip({ stats, mayOpenKeys }: { stats: ResearchStats; mayOpenKeys: boolean }) {
  const fault = researchFault(stats)
  if (!fault) return null
  return (
    <PageStatus
      ariaLabel="Research status"
      tone={fault.tone}
      sentence={fault.sentence}
      action={mayOpenKeys ? <Btn kind="open" to={KEY} size="sm" variant="primary">{fault.button}</Btn> : undefined}
    />
  )
}
