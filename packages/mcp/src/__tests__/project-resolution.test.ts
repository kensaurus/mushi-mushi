import { describe, it, expect } from 'vitest'
import { findProjectByRef, looksLikeProjectId, matchProjectByRemote, repoKeyOf } from '../project-resolution.js'
import { oneLineDescription, searchTools } from '../tool-search.js'

describe('repoKeyOf', () => {
  it('reads ssh, https, ssh:// and token remotes as one key', () => {
    const key = 'github.com/acme/shop'
    expect(repoKeyOf('git@github.com:acme/shop.git')).toBe(key)
    expect(repoKeyOf('https://github.com/acme/shop')).toBe(key)
    expect(repoKeyOf('https://github.com/Acme/Shop.git/')).toBe(key)
    expect(repoKeyOf('ssh://git@github.com/acme/shop.git')).toBe(key)
    expect(repoKeyOf('https://x-access-token:abc@github.com/acme/shop.git')).toBe(key)
    expect(repoKeyOf('github.com/acme/shop')).toBe(key)
  })

  it('keeps the host, so the same path on another host is another repo', () => {
    expect(repoKeyOf('https://gitlab.com/acme/shop')).toBe('gitlab.com/acme/shop')
  })

  it('returns null for empty or pathless values', () => {
    expect(repoKeyOf('')).toBeNull()
    expect(repoKeyOf(null)).toBeNull()
    expect(repoKeyOf('https://github.com/acme')).toBeNull()
  })
})

describe('matchProjectByRemote', () => {
  const projects = [
    { id: 'a', name: 'Shop', repoUrls: ['https://github.com/acme/shop'] },
    { id: 'b', name: 'Blog', repoUrls: [null, 'git@github.com:acme/blog.git'] },
    { id: 'c', name: 'Shop admin', repoUrls: ['https://github.com/acme/shop-admin'] },
  ]

  it('matches one project', () => {
    expect(matchProjectByRemote(projects, 'git@github.com:acme/blog.git')).toEqual({ kind: 'one', id: 'b' })
  })

  it('does not match a repo that only shares a prefix', () => {
    expect(matchProjectByRemote(projects, 'https://github.com/acme/sho')).toEqual({ kind: 'none' })
    expect(matchProjectByRemote(projects, 'https://github.com/acme/shop')).toEqual({ kind: 'one', id: 'a' })
  })

  it('calls two projects on one repo ambiguous, never a guess', () => {
    const twice = [...projects, { id: 'd', name: 'Shop staging', repoUrls: ['https://github.com/acme/shop.git'] }]
    expect(matchProjectByRemote(twice, 'https://github.com/acme/shop')).toEqual({ kind: 'ambiguous', ids: ['a', 'd'] })
  })

  it('matches nothing without a remote or without repo urls', () => {
    expect(matchProjectByRemote(projects, null)).toEqual({ kind: 'none' })
    expect(matchProjectByRemote([{ id: 'x' }], 'https://github.com/acme/shop')).toEqual({ kind: 'none' })
  })
})

describe('findProjectByRef', () => {
  const projects = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'Shop' },
    { id: '22222222-2222-4222-8222-222222222222', name: 'Blog' },
    { id: '33333333-3333-4333-8333-333333333333', name: 'blog' },
  ]

  it('finds by id or by name ignoring case and spaces', () => {
    expect(findProjectByRef(projects, projects[0]!.id)).toEqual({ kind: 'one', id: projects[0]!.id })
    expect(findProjectByRef(projects, '  shop ')).toEqual({ kind: 'one', id: projects[0]!.id })
  })

  it('reports two projects with the same name as ambiguous', () => {
    expect(findProjectByRef(projects, 'BLOG').kind).toBe('ambiguous')
  })

  it('reports an unknown name as none', () => {
    expect(findProjectByRef(projects, 'Docs')).toEqual({ kind: 'none' })
  })

  it('tells ids from names', () => {
    expect(looksLikeProjectId(projects[0]!.id)).toBe(true)
    expect(looksLikeProjectId('Shop')).toBe(false)
  })
})

describe('searchTools', () => {
  const tools = [
    { name: 'run_qa_story', title: 'Run a QA story', description: 'Run one QA story now. Returns the run id.' },
    { name: 'get_ci_costs', title: 'CI costs', description: 'What CI costs per workflow.' },
    { name: 'get_recent_reports', title: 'Recent reports', description: 'List recent bug reports, newest first.' },
  ]

  it('ranks a name match above a description match', () => {
    const hits = searchTools(tools, 'report')
    expect(hits.map((h) => h.name)).toEqual(['get_recent_reports'])
    expect(searchTools(tools, 'qa ci').map((h) => h.name)).toEqual(['run_qa_story', 'get_ci_costs'])
  })

  it('returns nothing for an empty query and caps the limit', () => {
    expect(searchTools(tools, '  ')).toEqual([])
    expect(searchTools(tools, 'run qa ci reports', 1)).toHaveLength(1)
  })

  it('keeps one line per tool', () => {
    expect(searchTools(tools, 'qa')[0]!.description).toBe('Run one QA story now.')
    expect(oneLineDescription('x'.repeat(300)).length).toBeLessThanOrEqual(160)
  })
})
