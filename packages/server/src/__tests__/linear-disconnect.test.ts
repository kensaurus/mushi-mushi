import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { disconnectLinear } from '../../supabase/functions/_shared/linear-disconnect.ts'

const P = 'p1'
const ACCESS = `project:${P}:linear_access_token`
const REFRESH = `project:${P}:linear_refresh_token`
const PASTED = `mushi/integration/${P}/linear/linear_api_key_ref`

/** A database whose Vault holds `names`; `broken` ones cannot be deleted. */
function withVault(names: string[], broken = new Set<string>(), others: Array<Record<string, unknown>> = []) {
  const vault = new Set(names)
  const db = makeFakeDb({
    project_settings: [
      { project_id: P, linear_access_token_ref: `vault://${ACCESS}`, linear_refresh_token_ref: `vault://${REFRESH}`, linear_api_key_ref: `vault://${PASTED}`, linear_workspace_name: 'Acme', linear_team_id: 't' },
      ...others,
    ],
  })
  db.rpc = (async (_fn: string, { secret_name: name }: { secret_name: string }) => {
    if (broken.has(name)) return { data: null, error: { code: 'XX000', message: 'no' } }
    return { data: vault.delete(name) ? 1 : 0, error: null }
  }) as unknown as typeof db.rpc
  return { db, vault, row: () => db.table('project_settings')[0]! }
}

describe('disconnectLinear', () => {
  it('clears the row and deletes every secret the project stored for Linear, nothing else', async () => {
    const { db, vault, row } = withVault([ACCESS, REFRESH, PASTED, 'project:p2:linear_access_token', `mushi/integration/${P}/sentry/sentry_auth_token_ref`])
    expect(await disconnectLinear(db as never, P)).toEqual({ error: null, notDeleted: [] })
    expect(row()).toMatchObject({ linear_access_token_ref: null, linear_refresh_token_ref: null, linear_api_key_ref: null, linear_workspace_name: null, linear_team_id: null })
    expect([...vault]).toEqual(['project:p2:linear_access_token', `mushi/integration/${P}/sentry/sentry_auth_token_ref`])
  })

  it('names what it could not delete, and a second try finds it although the row is empty', async () => {
    const broken = new Set([REFRESH])
    const { db, vault, row } = withVault([ACCESS, REFRESH], broken)
    expect(await disconnectLinear(db as never, P)).toEqual({ error: null, notDeleted: [REFRESH] })
    expect(row().linear_refresh_token_ref).toBeNull()
    broken.clear()
    expect(await disconnectLinear(db as never, P)).toEqual({ error: null, notDeleted: [] })
    expect(vault.size).toBe(0)
  })

  it('leaves a secret another project uses', async () => {
    const { db, vault } = withVault([PASTED], new Set(), [{ project_id: 'p2', linear_api_key_ref: `vault://${PASTED}` }])
    expect(await disconnectLinear(db as never, P)).toEqual({ error: null, notDeleted: [] })
    expect([...vault]).toEqual([PASTED])
  })

  it('a revoked app keeps the key somebody pasted', async () => {
    const { db, vault, row } = withVault([ACCESS, REFRESH, PASTED])
    await disconnectLinear(db as never, P, { keepApiKey: true })
    expect([...vault]).toEqual([PASTED])
    expect(row()).toMatchObject({ linear_api_key_ref: `vault://${PASTED}`, linear_team_id: 't', linear_access_token_ref: null })
  })
})
