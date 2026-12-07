/**
 * FILE: packages/server/supabase/functions/_shared/fine-tune-files.ts
 * PURPOSE: Delete the training files Mushi uploaded to OpenAI, after a job ends and before a project
 *          is deleted. Apart from fine-tune-vendor.ts so that `api`, which deletes projects, does not
 *          upload the vendor adapters too (its deployment size budget).
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveLlmKey } from './byok.ts'
import { LlmBudgetExceededError } from './llm-budget.ts'

declare const Deno: { env: { get(name: string): string | undefined } }

const OPENAI_BASE = 'https://api.openai.com/v1'

interface TrainingJob {
  id: string
  metrics: Record<string, unknown> | null
}

/** The OpenAI key the files were uploaded with, as fine-tune-vendor.ts picks it. `ours`: the operator's key. */
async function keyForFiles(db: SupabaseClient, projectId: string): Promise<{ key: string; ours: boolean } | null> {
  try {
    const resolved = await resolveLlmKey(db, projectId, 'openai', { openAiOnly: true })
    if (resolved?.key) return { key: resolved.key, ours: resolved.source === 'env' }
  } catch (err) {
    if (err instanceof LlmBudgetExceededError) return null
  }
  const env = Deno.env.get('OPENAI_API_KEY')
  return env ? { key: env, ours: true } : null
}

/**
 * The uploaded training file stays at OpenAI until deleted (`/v1/files` is
 * outside zero data retention), and the job no longer needs it once it has
 * ended. So the poll that sees the end deletes it and records when on the
 * job (`metrics.vendor_file_deleted_at`), once. A 404 means it is already
 * gone. A failed delete never fails the poll; it is kept on the job
 * (`metrics.vendor_file_delete_error`) so it can be seen and done by hand.
 * Returns OpenAI's HTTP status, 0 when it could not be reached, 200 when there
 * was nothing to delete.
 */
export async function deleteTrainingFile(db: SupabaseClient, job: TrainingJob, apiKey: string): Promise<number> {
  const metrics = (job.metrics ?? {}) as Record<string, unknown>
  const fileId = typeof metrics.vendor_file_id === 'string' ? metrics.vendor_file_id : null
  if (!fileId || metrics.vendor_file_deleted_at) return 200
  let patch: Record<string, unknown>
  let status = 0
  try {
    const res = await fetch(`${OPENAI_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${apiKey}` },
    })
    status = res.status
    patch = res.ok || res.status === 404
      ? { vendor_file_deleted_at: new Date().toISOString() }
      : { vendor_file_delete_error: `HTTP ${res.status}` }
  } catch (err) {
    patch = { vendor_file_delete_error: String(err).slice(0, 200) }
  }
  const { error } = await db.from('fine_tuning_jobs').update({ metrics: { ...metrics, ...patch } }).eq('id', job.id)
  if (error) console.warn('[fine-tune] could not record the training file delete', error.message)
  return status
}

/**
 * Before a project is deleted: ask OpenAI to delete every training file its jobs uploaded, cancelling
 * a job that still trains. Its rows and its key go with the project, so this cannot be retried
 * afterwards: the caller stops on `retry`. A file behind the customer's own key that OpenAI refuses,
 * or that has no key any more, is on their account; it is counted in `left` and does not block them.
 */
export async function deleteProjectTrainingFiles(db: SupabaseClient, projectId: string): Promise<{ status: 'done' | 'retry'; left: number }> {
  const { data, error } = await db.from('fine_tuning_jobs').select('id, status, metrics').eq('project_id', projectId)
  if (error) return { status: 'retry', left: 0 }
  const jobs = ((data ?? []) as Array<TrainingJob & { status: string }>).filter((j) => {
    const m = (j.metrics ?? {}) as Record<string, unknown>
    return m.vendor === 'openai' && typeof m.vendor_file_id === 'string' && !m.vendor_file_deleted_at
  })
  if (jobs.length === 0) return { status: 'done', left: 0 }
  const key = await keyForFiles(db, projectId)
  if (!key) return { status: 'done', left: jobs.length }
  let left = 0
  for (const job of jobs) {
    const vendorJobId = (job.metrics as Record<string, unknown>).vendor_job_id
    // A job that already ended answers an error here; the file delete below is what counts.
    if (job.status === 'training' && typeof vendorJobId === 'string') await fetch(`${OPENAI_BASE}/fine_tuning/jobs/${vendorJobId}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${key.key}` } }).catch(() => {})
    const status = await deleteTrainingFile(db, job, key.key)
    if ((status >= 200 && status < 300) || status === 404) continue
    if (!key.ours && (status === 401 || status === 403)) left++
    else return { status: 'retry', left }
  }
  return { status: 'done', left }
}
