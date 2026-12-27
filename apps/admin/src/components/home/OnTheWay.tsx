/**
 * FILE: apps/admin/src/components/home/OnTheWay.tsx
 * PURPOSE: What is moving toward your users: the fixes (tries and pull requests, not bugs) on their way, the
 *          ones that are stuck, the release they go out with, and what is live now. The bugs themselves stand
 *          in the picture over Home (components/ground/HomeGround).
 */

import { Link } from 'react-router-dom'
import type { HomeRelease, HomeSection } from '../../lib/projectHome'
import { releaseProgress, stationShown } from '../../lib/releaseStations'
import { stuckViewHref } from '../../lib/stuckView'
import { ReleaseTrainLine } from '../release/ReleaseStations'
import { StatusGlyph } from '../signal/StatusGlyph'
import { Section } from '../ui'
import { HomeSectionBody } from './HomeSectionBody'
import { LiveLine } from './ReleaseCard'

const ON_THE_WAY: Partial<Record<HomeRelease['stations'][number]['id'], string>> = { fix: 'being written or reviewed', ci: 'being tested', train: 'waiting to go in' }

export function OnTheWay({ section, projectId }: { section: HomeSection<HomeRelease>; projectId: string }) {
  const pipeline = `/pipeline?project=${encodeURIComponent(projectId)}`
  return (
    <Section title="On the way to your users" id="home-way">
      <HomeSectionBody section={section} what="what is on its way" notConnectedText="Connect your GitHub repo to see fixes move toward a release.">
        {(r) => {
          const moving = r.stations.filter((s) => ON_THE_WAY[s.id] && stationShown(s) > 0)
          const fixes = moving.reduce((n, s) => n + stationShown(s), 0)
          const { stuck } = releaseProgress(r.stations)
          return (
            <div className="flex flex-col gap-1.5 text-sm text-fg-secondary">
              {fixes > 0 || stuck > 0 ? (
                <p data-testid="home-way-fixes">
                  {fixes > 0 ? (
                    <Link to={pipeline} className="hover:underline">
                      <span className="font-medium text-fg">{fixes} {fixes === 1 ? 'fix' : 'fixes'}</span> on the way: {moving.map((s) => `${stationShown(s)} ${ON_THE_WAY[s.id]}`).join(', ')}
                    </Link>
                  ) : null}
                  {stuck > 0 ? (
                    <Link to={stuckViewHref(projectId)} className={`${fixes > 0 ? 'ml-3' : ''} inline-flex min-h-6 items-center gap-1.5 align-middle font-medium text-warn-foreground underline underline-offset-2`}>
                      <StatusGlyph tone="warn" />
                      {stuck} stuck
                    </Link>
                  ) : null}
                </p>
              ) : null}
              <ReleaseTrainLine train={r.train} href={pipeline} />
              {r.live !== undefined ? <LiveLine live={r.live} seenInApp={r.seenInApp ?? null} /> : null}
            </div>
          )
        }}
      </HomeSectionBody>
    </Section>
  )
}
