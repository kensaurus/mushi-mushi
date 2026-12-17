/**
 * FILE: apps/admin/src/lib/heldSample.ts
 * PURPOSE: Reading a random sample of an app's unread low and medium risk shipped fixes (ADR 0142), and
 *          what it proves about the rest. The server picks the fixes and does the math
 *          (_shared/acceptance-sampling.ts); the words here never claim more: "95% sure at most 4 of the
 *          44 are faulty", and only once every sampled fix was read and none had a fault.
 */

import { apiFetch } from './supabase'
import type { ApiResult } from './apiEnvelope'
import { automationField } from './automatedBrowser'

export interface SampleRun {
  id: string
  population: number
  sampleSize: number
  limit: number
  atMost: number
  readCount: number
  state: 'reading' | 'fault_found' | 'ready' | 'accepted'
  attemptIds: string[]
}

export interface SampleView {
  population: number
  options: Array<{ limit: number; sampleSize: number; atMost: number }>
  run: SampleRun | null
}

export const samplePath = (projectId: string) => `/v1/admin/projects/${projectId}/held-fixes/sample`

/** What reading this many with no fault proves. Reading them all proves it outright: no "95% sure". */
export function sampleClaim(s: { population: number; sampleSize: number; atMost: number }): string {
  if (s.sampleSize >= s.population) return `you have read all ${s.population}`
  return `95% sure at most ${s.atMost} of the ${s.population} ${s.atMost === 1 ? 'is' : 'are'} faulty`
}

export function startSampleRequest(projectId: string, limit: number): Promise<ApiResult<SampleRun>> {
  return apiFetch<SampleRun>(samplePath(projectId), { method: 'POST', body: JSON.stringify({ limit, ...automationField() }) })
}

export function acceptSampleRequest(projectId: string, runId: string, personProof: boolean): Promise<ApiResult<{ accepted?: number }>> {
  return apiFetch<{ accepted?: number }>(`/v1/admin/projects/${projectId}/held-fixes/sample/${runId}/accept`, {
    method: 'POST',
    body: JSON.stringify({ ...(personProof ? { personProof: true } : {}), ...automationField() }),
  })
}
