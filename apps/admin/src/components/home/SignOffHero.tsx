/**
 * FILE: apps/admin/src/components/home/SignOffHero.tsx
 * PURPOSE: Home's first line while promise N6 is broken (owner's North Star UI spec, 2026-12-14,
 *          §3.4, §3.6 item 1): high-risk held fixes shipped and nobody read the diff since. Says
 *          how many, how long they take to read (G9) and what else waits, with one link to
 *          Sign-offs. The counts are the ones the Sign-offs page and its sidebar badge show
 *          (lib/useSignOffCounts.tsx); DashboardPage decides when it shows (signOffHeroShown).
 */

import { Badge, Btn } from '../ui'
import type { HeldCounts } from '../../lib/heldCounts'
import { SIGN_OFFS_PATH, signOffDetail, signOffHeadline } from '../../lib/signOffs'
import { factAttrs, heldReadLeast } from '../../lib/facts'

export function SignOffHero({ counts, projectId }: { counts: HeldCounts; projectId: string }) {
  const detail = signOffDetail(counts)
  return (
    <section aria-labelledby="home-sign-off-title" className="border-t-2 border-warn pt-3" data-testid="home-sign-off-hero">
      <Badge tone="warn">Only a person can clear these</Badge>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 max-w-3xl">
          <h2 id="home-sign-off-title" className="text-base font-semibold text-fg">
            {signOffHeadline(counts)}
          </h2>
          {detail ? (
            <p className="mt-0.5 text-xs tabular-nums text-fg-secondary" data-testid="home-sign-off-detail" {...factAttrs('held.read_least_minutes', heldReadLeast(counts))}>
              {detail}
            </p>
          ) : null}
        </div>
        <Btn kind="open" size="sm" to={`${SIGN_OFFS_PATH}?project=${encodeURIComponent(projectId)}`} data-testid="home-sign-off-open">
          Read them, riskiest first
        </Btn>
      </div>
    </section>
  )
}
