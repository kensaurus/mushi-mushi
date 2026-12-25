import { describe, expect, it } from 'vitest'
import { codeCheckGroups, discoverySnippet, fixWords, inventoryTab, tabSearch } from './inventoryView'

describe('inventoryView (2026-11-18)', () => {
  it('puts the worst check first and the worst finding first inside it', () => {
    const groups = codeCheckGroups([
      { id: 'a', gate: 'radar', severity: 'warn' },
      { id: 'b', gate: 'radar', severity: 'error' },
      { id: 'c', gate: 'vulns', severity: 'info' },
      { id: 'd', gate: 'vulns', severity: 'warn' },
    ])
    expect(groups.map((g) => g.gate)).toEqual(['radar', 'vulns'])
    expect(groups[0].findings.map((f) => f.id)).toEqual(['b', 'a'])
    expect(groups[1].findings.map((f) => f.id)).toEqual(['d', 'c'])
  })

  it('reads what the check says to do, in either shape, and nothing it cannot read', () => {
    expect(fixWords({ explanation: 'Set a crawler sign-in.' })).toBe('Set a crawler sign-in.')
    expect(fixWords({ add_to_inventory: { page_id: 'search', testid: 'sort-by' } })).toBe('Add "sort-by" to the page "search" in the map file.')
    for (const none of [null, undefined, 'text', {}, { explanation: ' ' }]) expect(fixWords(none)).toBeNull()
  })

  it('opens old addresses on the tab that has the thing now', () => {
    const at = (search: string) => inventoryTab(new URLSearchParams(search))
    expect(['', 'tab=stories', 'tab=nonsense'].map(at)).toEqual(['stories', 'stories', 'stories'])
    expect(['tab=synthetic', 'action=n1', 'tab=tree&action=n1'].map(at)).toEqual(['tree', 'tree', 'tree'])
    expect(at('tab=drift')).toBe('gates')
    expect(at('tab=stories&action=n1')).toBe('stories')
  })

  it('changes the tab without taking the open thing along', () => {
    expect(tabSearch(new URLSearchParams('project=p&tab=gates&finding=f&map=1'), 'stories')).toBe('project=p')
    expect(tabSearch(new URLSearchParams('project=p&story=s'), 'tree', { action: 'a' })).toBe('project=p&tab=tree&action=a')
  })

  it('uses the current package, the same as Manage apps', () => {
    const s = discoverySnippet('p1')
    expect(s).toContain("from 'mushi-mushi'")
    expect(s).not.toContain('@mushi-mushi/web')
    expect(s).toContain('discoverInventory')
    expect(s).toContain("projectId: 'p1'")
  })
})
