/**
 * FILE: packages/server/supabase/functions/_shared/fine-tune-files.ts
 * PURPOSE: Delete the training files Mushi uploaded to OpenAI, after a job ends and before a project
 *          is deleted. Apart from fine-tune-vendor.ts so that `api`, which deletes projects, does not
 *          upload the vendor adapters too (its deployment size budget).
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveLlmKeys } from './byok.ts'
import { isOpenRouterBaseUrl } from './openai-model-id.ts'

declare const Deno: { env: { get(name: string): string | undefined } }

const OPENAI_BASE = 'https://api.openai.com/v1'

interface TrainingJob {
  id: string
  metrics: Record<string, unknown> | null
}

/** `ours`: the operator's key, so a file behind it is ours to delete. */
interface FileKey {
  key: string
  ours: boolean
}

/**
 * Every key a training file may have been uploaded with: the app's, then ours. The app may have added
 * its key after we uploaded with ours, so ours is always tried too. For deletes only: resolveLlmKeys
 * skips the AI budget and the AI switch, and nothing here calls a model. Files live at OpenAI itself,
 * so OpenRouter keys are left out (openAiOnly, and a key pointed at OpenRouter).
 */
export async function trainingFileKeys(db: SupabaseClient, projectId: string): Promise<FileKey[]> {
  const app = (await resolveLlmKeys(db, projectId, 'openai', { openAiOnly: true, ownOnly: true }))
    .filter((k) => !isOpenRouterBaseUrl(k.baseUrl))
    .map((k) => ({ key: k.key, ours: false }))
  const env = Deno.env.get('OPENAI_API_KEY')
  return env ? [...app.filter((k) => k.key !== env), { key: env, ours: true }] : app
}

/**
 * The uploaded training file stays at OpenAI until deleted (`/v1/files` is
 * outside zero data retention), and the job no longer needs it once it has
 * ended. So whoever sees the end deletes it and records when on the job
 * (`metrics.vendor_file_deleted_at`), once. A 404 can also mean another
 * account's file, so it counts as gone only when every key gets one. A failed
 * delete never throws; it is kept on the job (`metrics.vendor_file_delete_error`).
 *   gone     deleted, or every key says 404
 *   refused  only the app's own key can be at fault (401, 403), or there is no key
 *   retry    OpenAI could not answer, or refused our key
 */
export async function deleteTrainingFile(db: SupabaseClient, job: TrainingJob, keys: FileKey[]): Promise<'gone' | 'refused' | 'retry'> {
  const metrics = (job.metrics ?? {}) as Record<string, unknown>
  const fileId = typeof metrics.vendor_file_id === 'string' ? metrics.vendor_file_id : null
  if (!fileId || metrics.vendor_file_deleted_at) return 'gone'
  let result: 'gone' | 'refused' | 'retry' = keys.length ? 'gone' : 'refused'
  let problem = 'no OpenAI key'
  for (const { key, ours } of keys) {
    const answer = await fetch(`${OPENAI_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${key}` },
    }).catch((err) => String(err).slice(0, 200))
    if (typeof answer !== 'string') {
      if (answer.ok) {
        result = 'gone'
        break
      }
      if (answer.status === 404) continue
    }
    problem = typeof answer === 'string' ? answer : `HTTP ${answer.status}`
    const refused = !ours && typeof answer !== 'string' && (answer.status === 401 || answer.status === 403)
    if (!refused) result = 'retry'
    else if (result === 'gone') result = 'refused'
  }
  const patch = result === 'gone' ? { vendor_file_deleted_at: new Date().toISOString() } : { vendor_file_delete_error: problem }
  const { error } = await db.from('fine_tuning_jobs').update({ metrics: { ...metrics, ...patch } }).eq('id', job.id)
  if (error) console.warn('[fine-tune] could not record the training file delete', error.message)
  return result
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
  const keys = await trainingFileKeys(db, projectId).catch(() => null)
  if (!keys) return { status: 'retry', left: 0 }
  let left = 0
  for (const job of jobs) {
    const vendorJobId = (job.metrics as Record<string, unknown>).vendor_job_id
    if (job.status === 'training' && typeof vendorJobId === 'string') {
      // A job that already ended, or is on another account, answers an error here; the file delete below is what counts.
      for (const { key } of keys) {
        const res = await fetch(`${OPENAI_BASE}/fine_tuning/jobs/${vendorJobId}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${key}` } }).catch(() => null)
        if (res?.ok) break
      }
    }
    const result = await deleteTrainingFile(db, job, keys)
    if (result === 'retry') return { status: 'retry', left }
    if (result === 'refused') left++
  }
  return { status: 'done', left }
}
