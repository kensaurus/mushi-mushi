import { describe, expect, it } from 'vitest'
import { fixGateFor } from './fixGate'

const A = 'app-a'
const known = (projectRole: 'owner' | 'admin' | 'member' | 'viewer') => ({ projectRole, loading: false, error: null })

describe('fixGateFor', () => {
  it('a viewer of the app gets the line; owners, admins and members the button', () => {
    expect(fixGateFor(A, A, known('viewer'))).toBe('viewer')
    for (const r of ['owner', 'admin', 'member'] as const) expect(fixGateFor(A, A, known(r)), r).toBe('can')
  })
  it('while the role loads: neither; a failed read: the button, and the server decides', () => {
    expect(fixGateFor(A, A, { projectRole: null, loading: true, error: null })).toBe('loading')
    expect(fixGateFor(A, A, { projectRole: null, loading: false, error: 'offline' })).toBe('can')
    expect(fixGateFor(A, A, { projectRole: null, loading: false, error: null })).toBe('can')
  })
  it('a bug of another app, or of no known app, keeps the button whatever the active app\'s role', () => {
    expect(fixGateFor('app-b', A, known('viewer'))).toBe('can')
    expect(fixGateFor(null, A, known('viewer'))).toBe('can')
    expect(fixGateFor(A, null, known('viewer'))).toBe('can')
  })
})
