/**
 * FILE: apps/admin/src/lib/orgAiKeys.test.ts
 * PURPOSE: The words of a team's AI keys tab (lead, 2026-12-05), the link to
 *          it from /org/<slug>/settings/keys, and the sentence after a removal
 *          that says where the same key is still saved without naming a team
 *          the person is not in.
 */

import { describe, expect, it } from 'vitest'
import { keyCopiesSentence, keyCopyLinks, orgKeyHealthWord, orgKeyNoRemoveReason, orgKeyRemoveConfirm, orgKeyRemoveLabel } from './orgAiKeys'
import { resolveOrgSettingsLink } from './orgSettingsRoute'

const place = (name: string, id = `org-${name}`) => ({ scope: 'organization' as const, organizationId: id, organizationName: name, organizationSlug: name, projectName: null })

describe('after a key is removed', () => {
  it('says nothing when no other row holds the key', () => {
    expect(keyCopiesSentence({ places: [], hidden: 0 })).toBeNull()
    expect(keyCopiesSentence(undefined)).toBeNull()
  })

  it('names the teams the person is in and only counts the rest', () => {
    expect(keyCopiesSentence({ places: [place('kenji')], hidden: 0 })).toBe('The same key is still saved in kenji. If it no longer works, remove it there too.')
    expect(keyCopiesSentence({ places: [place('kenji')], hidden: 1 })).toBe("The same key is still saved in kenji and 1 other place you can't see. If it no longer works, remove it there too.")
    expect(keyCopiesSentence({ places: [], hidden: 2 })).toBe("The same key is still saved in 2 other places you can't see. If it no longer works, remove it there too.")
  })

  it('links to the AI keys tab of each named team, once', () => {
    expect(keyCopyLinks({ places: [place('kenji', 'o1'), { ...place('kenji', 'o1'), scope: 'project', projectName: 'glot' }], hidden: 3 })).toEqual([
      { label: 'AI keys in kenji', to: '/organization/members?org=o1&tab=keys' },
    ])
  })
})

describe('a key on the team page', () => {
  it('a key the provider rejects reads so, whatever else is stored', () => {
    expect(orgKeyHealthWord({ status: 'active', testStatus: 'error_auth' })).toEqual({ word: 'Rejected by the provider', tone: 'danger' })
    expect(orgKeyHealthWord({ status: 'active', testStatus: 'ok' }).word).toBe('Works')
  })

  it('offers removal only where the server allows it, and says why not otherwise', () => {
    expect(orgKeyRemoveLabel({ removal: 'yes' })).toBe('Remove')
    expect(orgKeyRemoveLabel({ removal: 'if_dead' })).toBe('Remove if it no longer works')
    expect(orgKeyRemoveLabel({ removal: 'no' })).toBeNull()
    expect(orgKeyNoRemoveReason({ scope: 'universal' })).toContain('once it stops working')
  })

  it("removing another owner's key says it is tested first and its owner is told", () => {
    const text = orgKeyRemoveConfirm({ removal: 'if_dead', scope: 'universal', providerName: 'Anthropic (Claude)', keyHint: '…RwAA' }, 'mushi-company')
    expect(text).toBe(
      'Mushi Mushi tests the Anthropic (Claude) key ending in RwAA first. It is removed only if Anthropic (Claude) rejects it, and then from every organization its owner uses it in. Its owner gets an email.',
    )
  })
})

describe('/org/<slug>/settings/keys', () => {
  it("opens the team's AI keys tab (a team with no apps has no other page for them)", () => {
    const orgs = [{ id: 'o1', slug: 'mushi-company' }]
    for (const sub of ['keys', 'ai-keys']) {
      expect(resolveOrgSettingsLink('mushi-company', sub, orgs)).toEqual({ kind: 'redirect', to: '/organization/members?org=o1&tab=keys', orgId: 'o1' })
    }
  })
})
