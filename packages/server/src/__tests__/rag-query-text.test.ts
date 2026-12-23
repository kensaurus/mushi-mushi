/** The code search sends a report's words to the embedding provider cleaned, like a prompt. */
import { expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { expectNoPerson, withPerson } from './__stubs__/person-in-text.ts'

const sent = vi.hoisted(() => [] as string[])
vi.mock('../../supabase/functions/_shared/embeddings.ts', () => ({ createEmbedding: async (text: string) => { sent.push(text); return [1] } }))

it('cleans every part of the query', async () => {
  const { getRelevantCode } = await import('../../supabase/functions/_shared/rag.ts')
  const db = makeFakeDb({ project_settings: [{ project_id: 'p1', codebase_index_enabled: true }] }, { rpc: () => [] })
  await getRelevantCode(db as never, 'p1', { symptom: withPerson('Pay does nothing.'), action: withPerson('I tap pay.'), component: withPerson('Checkout') })
  expect(sent).toHaveLength(1)
  expectNoPerson(sent[0]!, 'Pay does nothing.', 'I tap pay.', 'Checkout')
})
