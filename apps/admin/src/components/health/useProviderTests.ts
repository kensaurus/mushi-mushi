/**
 * FILE: apps/admin/src/components/health/useProviderTests.ts
 * PURPOSE: One tiny call to an AI provider, on request, and what it found. The page holds it, so a result
 *          stays while the reader goes to another section and back.
 */

import { useState } from 'react'
import { describeApiFailure } from '../../lib/humanizeApiError'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'

export const PROVIDERS = ['anthropic', 'openai'] as const
type Provider = (typeof PROVIDERS)[number]
export const PROVIDER_NAME: Record<Provider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' }

export interface ProviderTests {
  results: Record<string, { status: string; latencyMs: number; detail?: string; at: string }>
  testing: string | null
  test: (kind: Provider) => Promise<void>
}

export function useProviderTests(): ProviderTests {
  const toast = useToast()
  const [testing, setTesting] = useState<string | null>(null)
  const [results, setResults] = useState<ProviderTests['results']>({})

  async function test(kind: Provider) {
    setTesting(kind)
    try {
      const res = await apiFetch<{ status: string; latencyMs: number; detail?: string }>(
        `/v1/admin/health/integration/${kind}`,
        { method: 'POST' },
      )
      if (!res.ok || !res.data) {
        const t = describeApiFailure(res.error, `Could not test ${PROVIDER_NAME[kind]}`)
        toast.error(t.title, t.description)
        setResults((prev) => ({
          ...prev,
          [kind]: { status: 'down', latencyMs: 0, detail: res.error?.message, at: new Date().toISOString() },
        }))
        return
      }
      setResults((prev) => ({
        ...prev,
        [kind]: { ...res.data!, at: new Date().toISOString() },
      }))
      if (res.data.status === 'ok') toast.success(`${kind} healthy`, `${res.data.latencyMs}ms`)
      else toast.error(`${kind} probe ${res.data.status}`, res.data.detail)
    } finally {
      setTesting(null)
    }
  }

  return { results, testing, test }
}
