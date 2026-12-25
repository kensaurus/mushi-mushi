/**
 * The inventory action a fix is about: its label, page, story and expected outcome go into the
 * fix prompt, so each node is looked up in the app the fix belongs to.
 */
import { describe, expect, it } from 'vitest'
import { loadInventoryAnchor } from '../../supabase/functions/_shared/fix-inventory-anchor.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const node = (project_id: string, id: string, node_type: string, label: string, metadata: Record<string, unknown> = {}) => ({ id, project_id, node_type, label, metadata })
const edge = (source_node_id: string, edge_type: string, target_node_id: string) => ({ project_id: 'app-a', source_node_id, edge_type, target_node_id })

const db = () =>
  makeFakeDb({
    graph_nodes: [
      node('app-a', 'report-a', 'report_group', 'r1'),
      node('app-a', 'action-a', 'action', 'Save', { action: 'Saves the form', expected_outcome: { toast: 'Saved' } }),
      node('app-a', 'el-a', 'element', 'button'),
      node('app-a', 'page-a', 'page_v2', 'Form', { path: '/form', page_id: 'form' }),
      node('app-a', 'story-a', 'user_story', 'save-form', { title: 'Save a form' }),
      node('app-b', 'action-b', 'action', 'Other action', { expected_outcome: { toast: 'Other' } }),
    ],
    graph_edges: [
      edge('report-a', 'reports_against', 'action-a'),
      edge('el-a', 'triggers', 'action-a'),
      edge('page-a', 'contains', 'el-a'),
      edge('action-a', 'implements', 'story-a'),
    ],
  }) as never

const SAVE = {
  actionNodeId: 'action-a',
  actionLabel: 'Save',
  actionDescription: 'Saves the form',
  pagePath: '/form',
  pageId: 'form',
  storyId: 'save-form',
  storyTitle: 'Save a form',
  expectedOutcome: { toast: 'Saved' },
}

describe('loadInventoryAnchor', () => {
  it('walks from the report to its action, page and story', async () => {
    expect(await loadInventoryAnchor(db(), 'app-a', 'r1', null)).toEqual(SAVE)
  })
  it('takes an action of the same app that the caller names', async () => {
    expect(await loadInventoryAnchor(db(), 'app-a', 'r-unknown', 'action-a')).toEqual(SAVE)
  })
  it('takes no action of another app', async () => {
    expect(await loadInventoryAnchor(db(), 'app-a', 'r1', 'action-b')).toBeNull()
  })
})
