/**
 * FILE: apps/admin/src/components/nav/PlaceMenu.test.tsx
 * PURPOSE: What a closed step says in small print: the pages that need you first, and never a silent one that does.
 */
import { describe, expect, it } from 'vitest'
import type { NavBadgeStatus } from '../../lib/navBadges'
import { namedPages } from './PlaceMenu'

type Place = Parameters<typeof namedPages>[0]
const page = (label: string) => ({ path: `/${label.toLowerCase()}`, label }) as Place['groups'][number]['items'][number]
const settings = { id: 'settings', groups: [{ id: 'all', title: null, items: [page('Settings'), page('Team'), page('Billing')] }] } as unknown as Place
const names = (statusOf: Record<string, NavBadgeStatus>) => namedPages(settings, (item) => statusOf[item.label] ?? null).map((n) => n.item.label)

describe('namedPages', () => {
  it('leaves out the page named like its step, which says nothing new', () => {
    expect(names({})).toEqual(['Team', 'Billing'])
  })

  // REGRESSION (review, 2026-12-27): "2 AI keys need you" was hidden while Settings was closed.
  it('names it when it needs you, before the pages that do not', () => {
    expect(names({ Settings: { count: 2, tone: 'warn', label: '2 AI keys need you' } as NavBadgeStatus })).toEqual(['Settings', 'Team', 'Billing'])
  })
})
