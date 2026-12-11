/**
 * FILE: apps/admin/src/lib/metricRegistry.test.ts
 * PURPOSE: Cross-page metric parity (console walk r8, 2026-12-11). Four review rounds each found one
 *          figure shown under several definitions: "shipped in 30 days" 74 · 139 · 149 · 139,
 *          "stuck" 5 · 8 · 9 · 11 · 12, "shipped unread" 7/7 beside 62, release age 204 d beside a
 *          deploy an hour old. Each page had read its own source.
 *
 * METRIC_REGISTRY below lists every number that appears on more than one page, with its ONE
 * definition (the server rule and the console selector) and every place that shows it. The tests:
 *   1. every display imports the registered selector from the registered module (a page that
 *      computes the number itself, or reads another field, fails here);
 *   2. no display keeps a retired source or label (`forbidden`);
 *   3. names are unique: two different numbers never share a name;
 *   4. the selectors agree on one fixture with the walk's numbers (the parts add up to the total).
 *
 * HOW ANOTHER CLUSTER ADDS A METRIC: append an entry. `server` names the file and function that
 * define it; `shows` lists each console file that displays it, with the export it must import and
 * the module it comes from (src-relative, without extension); `forbidden` lists source patterns
 * that mean a second definition crept back (an old field, an old label). If the number is also
 * computed on the server, add a `serverChecks` pattern the server file must contain. Then, if the
 * selector is pure, add its walk numbers to the fixture test at the bottom. The registry lives in
 * this test file (not a lib module) so knip's production run does not see a test-only module.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PipelineGroup, PipelineStage } from './pipeline'
import { needsYouCount, stuckByProject } from './pipelineSignals'
import { splitEmptyStages, stageStuckWords } from '../components/pipeline/PipelineFunnel'
import { FIXED_NAMES } from './numberNames'
import { heldRiskWords } from './heldCounts'
import { lastShipOf } from './appSignals'
import { releaseProgress, stationsFromStages } from './releaseStations'

const SRC = join(__dirname, '..')
const SERVER = join(__dirname, '../../../../packages/server/supabase/functions')

interface Display {
  /** src-relative file that shows the number. */
  file: string
  /** The export it must import (the one selector or name). */
  uses: string
  /** src-relative module, without extension, it must come from. */
  from: string
}

interface RegisteredMetric {
  id: string
  /** What is counted, over which window: the console's name for it. Unique across the registry. */
  name: string
  /** The one definition on the server: file (functions-relative) and the rule. */
  server: string
  shows: Display[]
  /** Source patterns a display must not contain: a retired field or label. */
  forbidden?: Array<{ file: string; pattern: RegExp; why: string }>
  /** Patterns a server file must contain, so the server keeps the one rule. */
  serverChecks?: Array<{ file: string; pattern: RegExp; why: string }>
}

const METRIC_REGISTRY: readonly RegisteredMetric[] = [
  {
    id: 'stuck',
    name: 'Stuck (every pipeline group with tone stuck)',
    server: '_shared/pipeline-view.ts buildPipeline: groups with tone "stuck"; byProject per app before the 100-item cut',
    shows: [
      { file: 'pages/PipelinePage.tsx', uses: 'needsYouCount', from: 'lib/pipelineSignals' },
      { file: 'pages/ProjectsPage.tsx', uses: 'stuckByProject', from: 'lib/pipelineSignals' },
      { file: 'components/pipeline/PipelineFunnel.tsx', uses: 'stageStuckWords', from: 'components/pipeline/PipelineFunnel' },
      { file: 'components/home/ReleaseCard.tsx', uses: 'releaseProgress', from: 'lib/releaseStations' },
    ],
    forbidden: [
      { file: 'components/projects/projectNextSteps.ts', pattern: /stuck\s*=.*pdca_bottleneck_count/, why: 'Apps read the PDCA bottleneck count as "stuck" (5 beside 12, r8 #3)' },
      { file: 'components/projects/ProjectNextStepsPanel.tsx', pattern: /pdca_bottleneck_count/, why: 'the stuck column is the pipeline split (r8 #3)' },
      { file: 'components/pipeline/PipelineFunnel.tsx', pattern: /s\.count === 0 && s\.id !== selected/, why: 'a stage with stuck work folded into "Empty now" (r8 #4)' },
    ],
    serverChecks: [{ file: '_shared/pipeline-view.ts', pattern: /byProject: countByProject\(items\)/, why: 'per-app counts over every item, not the cut list' }],
  },
  {
    id: 'bugs_with_fix_30d',
    name: FIXED_NAMES.withFix30d,
    server: '_shared/report-repair.ts withFixInWindow (report_repair: agent_fix or owner_fix, repaired_at in the window)',
    shows: [
      { file: 'pages/TimelinePage.tsx', uses: 'FIXED_NAMES', from: 'lib/numberNames' },
    ],
    forbidden: [
      { file: 'pages/TimelinePage.tsx', pattern: /FIXED_NAMES\.marked30d|Live, last 30 days/, why: 'Timeline read reports.fixed_at as "Live" (139 beside 149, r8 #1)' },
      { file: 'lib/promiseHealth.ts', pattern: /repair_paths: 'Bugs repaired'/, why: 'Judge called closes without a fix "repaired" (r8 #1)' },
    ],
    serverChecks: [
      { file: 'api/routes/ux-timeline.ts', pattern: /from\('report_repair'\)/, why: 'the Timeline month reads the repairs' },
      { file: '_shared/ux-timeline.ts', pattern: /withFixInWindow\(/, why: 'the Timeline month counts by the one rule' },
      { file: '_shared/promise-health.ts', pattern: /with_fix: withFixInWindow\(/, why: "Judge's N3 carries the same count" },
    ],
  },
  {
    id: 'mushi_fix_shipped_30d',
    name: FIXED_NAMES.mushiFix30d,
    server: '_shared/fix-queue.ts buildFixQueue counts.done (merged or live, shipped in the 30-day window); the list is capped, the count is not',
    shows: [
      { file: 'pages/FixesQueuePage.tsx', uses: 'FIXED_NAMES', from: 'lib/numberNames' },
      { file: 'pages/FixesQueuePage.tsx', uses: 'showAllLabel', from: 'lib/fixQueue' },
    ],
    forbidden: [{ file: 'pages/FixesQueuePage.tsx', pattern: /Show all \{allRows\.length\}/, why: '"Show all 50" under 74 (r8 #1)' }],
  },
  {
    id: 'deploys_30d',
    name: 'Deploys, last 30 days',
    server: '_shared/deploy-timeline.ts buildDeployTimeline (distinct production commits, live-observation.ts); lists 40, counts all',
    shows: [{ file: 'components/releases/DeployTimeline.tsx', uses: 'olderDeploysLabel', from: 'components/releases/DeployTimeline' }],
    forbidden: [{ file: 'components/releases/DeployTimeline.tsx', pattern: /Show \{pluralizeWithCount\(data\.deploys\.length - FIRST_ROWS/, why: '6 + "34 older" under "139" (r8 #9)' }],
  },
  {
    id: 'held_unread_high',
    name: 'Shipped past a hold, not read yet, high risk (no file list counts as unknown, never low)',
    server: '_shared/hold-decisions-db.ts loadHeldShips counts (high includes riskUnknown)',
    shows: [
      { file: 'pages/FixesHeldPage.tsx', uses: 'heldRiskWords', from: 'lib/heldFixes' },
      { file: 'lib/homeOwnerGates.ts', uses: 'heldRiskWords', from: 'lib/heldCounts' },
    ],
    serverChecks: [{ file: '_shared/hold-decisions-db.ts', pattern: /const isHigh = unknownRisk \|\|/, why: 'an empty file list is not low risk (r8 #2a)' }],
  },
  {
    id: 'shipped_unread',
    name: 'Shipped unread (every fix shipped in 30 days, batch ships included)',
    server: '_shared/fix-supervision.ts summarizeSupervision with the shipped attempts (fix_attempts.shipped_at)',
    shows: [],
    serverChecks: [
      { file: '_shared/fix-supervision.ts', pattern: /ships\.error \? null : shipRows/, why: 'the strip counts shipped attempts, not decisions only (7/7 beside 62, r8 #2)' },
      { file: '_shared/promise-health-db.ts', pattern: /shipRows\.filter\(\(a\) => highIds\.has\(a\.id\)\)/, why: "Judge's N6 counts the same shipped fixes" },
    ],
  },
  {
    id: 'fix_openers_24h',
    name: 'Apps that opened a fix, last 24 h',
    server: '_shared/pipeline-view.ts dispatcher status (server dispatches, local and MCP runs, 24 h)',
    shows: [{ file: 'pages/PipelinePage.tsx', uses: 'openerSummaryLine', from: 'lib/pipeline' }],
    forbidden: [{ file: 'pages/PipelinePage.tsx', pattern: /server \{openers\.server\} · local \{openers\.local\}/, why: 'bare "server 0 · local 0" beside fix counts (r8 #5)' }],
  },
  {
    id: 'last_ship',
    name: 'Release age (newest production deploy, else newest release)',
    server: 'api/routes/portfolio.ts loadLastDeploys (live-observation.ts) + latestRelease',
    shows: [
      { file: 'components/portfolio/AppSignalGrid.tsx', uses: 'lastShipOf', from: 'lib/appSignals' },
    ],
    forbidden: [{ file: 'lib/appSignals.ts', pattern: /const shipped = card\.latestRelease\?\.publishedAt/, why: 'release age from 7-month-old test releases (r8 #10)' }],
  },
]

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8')

/** True when `source` imports `name` from a specifier ending in `module` (named import, any order). */
function importsFrom(source: string, name: string, module: string, file: string): boolean {
  // The file that defines the selector uses it without importing it.
  if (file.replace(/\.tsx?$/, '') === module) return new RegExp(`export (function|const) ${name}\\b`).test(source)
  const leaf = module.split('/').pop()!
  const re = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g
  for (const m of source.matchAll(re)) {
    const names = m[1]!.split(',').map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0])
    if (names.includes(name) && (m[2]!.endsWith(`/${leaf}`) || m[2] === `./${leaf}`)) return true
  }
  return false
}

describe('metric registry: one definition per number shown on more than one page', () => {
  it('names are unique: two different numbers never share a name', () => {
    const names = METRIC_REGISTRY.map((m) => m.name)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(METRIC_REGISTRY.map((m) => m.id)).size).toBe(METRIC_REGISTRY.length)
  })

  for (const m of METRIC_REGISTRY) {
    for (const d of m.shows) {
      it(`${m.id}: ${d.file} reads ${d.uses} from ${d.from}`, () => {
        expect(importsFrom(read(SRC, d.file), d.uses, d.from, d.file), `${d.file} must import ${d.uses} from ${d.from} (${m.server})`).toBe(true)
      })
    }
    for (const f of m.forbidden ?? []) {
      it(`${m.id}: ${f.file} keeps no second definition`, () => {
        expect(read(SRC, f.file), f.why).not.toMatch(f.pattern)
      })
    }
    for (const s of m.serverChecks ?? []) {
      it(`${m.id}: server ${s.file} keeps the one rule`, () => {
        expect(read(SERVER, s.file), s.why).toMatch(s.pattern)
      })
    }
  }
})

// The walk's numbers on one fixture: mushi-mushi, 2026-12-11.
describe('metric registry: the selectors agree on the walk fixture', () => {
  const g = (id: string, stage: PipelineStage['id'], count: number, byProject: Record<string, number>): PipelineGroup =>
    ({ id, stage, tone: 'stuck', label: id, count, oldestAt: null, actions: [], settings: null, items: [], byProject }) as PipelineGroup
  const stages: PipelineStage[] = [
    // Refused reports are stuck too (Reported stage); Home's Waiting station holds them.
    { id: 'reported', label: 'Reported', count: 3, stuck: 3, oldestAt: null, groups: [g('intake_rejected', 'reported', 3, { mm: 3 })] },
    { id: 'triaged', label: 'Diagnosed', count: 13, stuck: 9, oldestAt: null, groups: [g('waiting_pr_closed', 'triaged', 5, { mm: 5 }), g('parked_after_tries', 'triaged', 3, { mm: 3 }), g('no_fix_old', 'triaged', 1, { mm: 1 })] },
    { id: 'review', label: 'In review', count: 2, stuck: 2, oldestAt: null, groups: [g('agent_decide', 'review', 2, { mm: 2 })] },
    { id: 'train', label: 'Waiting to merge', count: 0, stuck: 0, oldestAt: null, groups: [] },
    { id: 'merged', label: 'Merged', count: 0, stuck: 1, stuckApart: 1, oldestAt: null, groups: [g('revert_held', 'merged', 1, { mm: 1 })] },
    { id: 'ci', label: 'Tests', count: 0, stuck: 0, oldestAt: null, groups: [] },
  ]

  it('stuck: the header, the stage boxes, Home\'s stations and the per-app split are one number', () => {
    const total = needsYouCount(stages).total
    expect(total).toBe(15)
    // Home's "N stuck." line (ReleaseCard releaseStuckLine) adds the stations' stuck and the reverts.
    expect(releaseProgress(stationsFromStages(stages)).stuck).toBe(total)
    const boxes = splitEmptyStages(stages, null).boxes
    expect(boxes.reduce((n, s) => n + (stageStuckWords(s) ? Number.parseInt(stageStuckWords(s)!.lead, 10) : 0), 0)).toBe(total)
    expect(stuckByProject(stages).get('mm')).toBe(total)
  })

  it('held: 62 not read, 16 known high risk and 5 with no file list, never "16 high risk" alone', () => {
    expect(heldRiskWords({ highUnreviewed: 21, riskUnknownUnreviewed: 5 })).toBe('16 of them high risk, 5 with no file list (risk unknown)')
  })

  it('release age: a deploy an hour ago is the newest ship, not a 204-day-old release', () => {
    const now = Date.parse('2026-12-11T12:00:00Z')
    const iso = (h: number) => new Date(now - h * 3600_000).toISOString()
    expect(lastShipOf({ lastDeploy: { at: iso(1), label: '3568c91' }, latestRelease: { version: 'v3.0.0', publishedAt: iso(24 * 204) } })).toMatchObject({ kind: 'deploy' })
  })
})
