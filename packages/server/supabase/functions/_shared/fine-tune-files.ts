/**
 * FILE: packages/server/supabase/functions/_shared/fine-tune-files.ts
 * PURPOSE: Delete the training files Mushi uploaded to OpenAI, after a job ends and before a project
 *          is deleted. Apart from fine-tune-vendor.ts so that `api`, which deletes projects, does not
 *          upload the vendor adapters too (its deployment size budget).
 */
import { cleanText } from './clean-text.ts'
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

/** A key's fingerprint: 16 hex characters of its SHA-256, never the key itself. */
export async function keyFingerprint(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
  return [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Which key uploaded a training file, kept on the job at submit (`metrics.vendor_file_key`), so its
 * delete goes to the account that holds it. `ours` when it is the platform key.
 */
export async function uploaderRecord(apiKey: string): Promise<{ owner: 'ours' | 'app'; hash: string }> {
  return { owner: apiKey === Deno.env.get('OPENAI_API_KEY') ? 'ours' : 'app', hash: await keyFingerprint(apiKey) }
}

/** The uploader record on a job, or null for jobs from before it was kept. */
function uploaderOf(metrics: Record<string, unknown>): { owner: 'ours' | 'app'; hash: string } | null {
  const r = metrics.vendor_file_key as { owner?: unknown; hash?: unknown } | undefined
  return r && (r.owner === 'ours' || r.owner === 'app') && typeof r.hash === 'string' ? { owner: r.owner, hash: r.hash } : null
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
 * With the uploader record (MB-111) only the key that uploaded it is asked, so its 404 means gone. When
 * that key is no longer here: the app's file is asked of the app's other keys and never counts as gone
 * on a 404 (it is on their account: refused); ours is asked of our current key. `proven`: the caller's
 * key has just read the job, so it is on the file's account (the job-end poll).
 */
export async function deleteTrainingFile(db: SupabaseClient, job: TrainingJob, keys: FileKey[], opts: { proven?: boolean } = {}): Promise<'gone' | 'refused' | 'retry'> {
  const metrics = (job.metrics ?? {}) as Record<string, unknown>
  const fileId = typeof metrics.vendor_file_id === 'string' ? metrics.vendor_file_id : null
  if (!fileId || metrics.vendor_file_deleted_at) return 'gone'
  const uploader = opts.proven ? null : uploaderOf(metrics)
  let trust404 = true
  if (uploader) {
    const hashes = await Promise.all(keys.map((k) => keyFingerprint(k.key)))
    const same = keys.find((_, i) => hashes[i] === uploader.hash)
    if (same) keys = [{ key: same.key, ours: uploader.owner === 'ours' }]
    else {
      keys = keys.filter((k) => k.ours === (uploader.owner === 'ours'))
      trust404 = uploader.owner === 'ours'
    }
  }
  let result: 'gone' | 'refused' | 'retry' = keys.length ? 'gone' : uploader?.owner === 'ours' ? 'retry' : 'refused'
  let problem = keys.length ? 'no OpenAI key' : 'the key that uploaded it is gone'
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
      if (answer.status === 404 && trust404) continue
      if (answer.status === 404) {
        problem = 'HTTP 404 from a key other than the one that uploaded it'
        if (result === 'gone') result = 'refused'
        continue
      }
    }
    problem = typeof answer === 'string' ? answer : `HTTP ${answer.status}`
    const refused = !ours && typeof answer !== 'string' && (answer.status === 401 || answer.status === 403)
    if (!refused) result = 'retry'
    else if (result === 'gone') result = 'refused'
  }
  const patch = result === 'gone' ? { vendor_file_deleted_at: new Date().toISOString() } : { vendor_file_delete_error: problem }
  const { error } = await db.from('fine_tuning_jobs').update({ metrics: { ...metrics, ...patch } }).eq('id', job.id)
  if (error) console.warn('[fine-tune] could not record the training file delete', cleanText(error.message))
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
