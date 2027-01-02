/**
 * @vitest-environment jsdom
 *
 * The costliest task carries the name every other spend list gives it ("Screen scores"), not the part
 * before its colon ("Api").
 */

import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, it } from 'vitest'
import { taskName } from '../../lib/llmOperations'
import { CostSnapshotStrip } from './CostSnapshotStrip'
import { EMPTY_COST_STATS } from './types'

it('names the costliest task in full', () => {
  const stats = { ...EMPTY_COST_STATS, totalSpendUsd: 5, topOperation: 'api:ux-scorecard', topOperationUsd: 1.68 }
  const html = renderToStaticMarkup(<MemoryRouter><CostSnapshotStrip stats={stats} fetchedAt={null} /></MemoryRouter>)
  expect(taskName('api:ux-scorecard')).toBe('Screen scores')
  expect(html).toContain('>Screen scores<')
})
