import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { RewardsTabNav } from '../components/rewards/RewardsTabNav'
import { RewardsSnapshotStrip } from '../components/rewards/RewardsSnapshotStrip'
import { EMPTY_REWARDS_STATS } from '../components/rewards/types'

describe('Rewards responsive chrome', () => {
  it('RewardsTabNav renders scrollable segmented control', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <RewardsTabNav active="overview" onChange={() => {}} />
      </MemoryRouter>,
    )
    expect(html).toContain('overflow-x-auto')
    expect(html).toContain('Overview')
    expect(html).toContain('Settings')
  })

  // The ladder and the lists below carry the numbers: the line has none as tiles.
  it('RewardsSnapshotStrip is one line, never a row of tiles', () => {
    const line = (over: object) => renderToStaticMarkup(
      <MemoryRouter>
        <RewardsSnapshotStrip stats={{ ...EMPTY_REWARDS_STATS, organizationId: 'org-1', ...over }} entitled statsFetchedAt={null} onTab={() => {}} />
      </MemoryRouter>,
    )
    for (const html of [line({}), line({ projectRewardsEnabled: true, activeContributors30d: 56, pointsAwarded30d: 981 })]) {
      expect(html).toContain('Rewards are o')
      expect(html).not.toContain('<dl')
    }
  })
})
