/**
 * FILE: packages/server/supabase/functions/_shared/cursor-pr-comment.ts
 * PURPOSE: A GitHub comment that @mentions Cursor on a pull request Mushi
 *          started. Cursor's own follow-up does not add a commit to those
 *          runs. When the app continues pull requests (ask_continues_pr),
 *          this stores the same ask the console uses, on the same branch.
 *          Otherwise it replies with why. It never closes the pull request
 *          and the reply never quotes the comment.
 *
 *          This runs only when GitHub sends `issue_comment`. The App's
 *          event subscription is not in this repo.
 */

import { PERSON_ANSWER_MAX, parsePersonAnswer } from './person-answer.ts'
import { canonicalPrUrl } from './pr-substance.ts'

const MENTION = /(?:^|\s)@cursor\b/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STAYS = 'The pull request stays open.'

export interface GithubCursorCommentPayload {
  action?: string
  issue?: { html_url?: string; pull_request?: unknown }
  comment?: { body?: string; user?: { type?: string } }
}

export interface CursorCommentIo {
  continues: (projectId: string) => Promise<boolean>
  kick: () => Promise<void>
  reply: (prUrl: string, projectId: string, text: string) => Promise<void>
}

// deno-lint-ignore no-explicit-any
type Db = {
  from: (table: string) => any
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>
}

interface FixRow {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  pr_state: string | null
  merged_at: string | null
  commit_sha: string | null
  external_agent_ref: unknown
  pr_url: string | null
}

function payerOf(ref: unknown): { id: string | null; kind: 'pool' | 'legacy' | null } {
  const r = ref as { key_id?: unknown; key_source?: unknown } | null
  if (typeof r?.key_id === 'string' && UUID.test(r.key_id)) return { id: r.key_id, kind: 'pool' }
  if (r?.key_source === 'legacy') return { id: null, kind: 'legacy' }
  return { id: null, kind: null }
}

function isOpen(fix: FixRow): boolean {
  return !fix.merged_at && (fix.pr_state === 'open' || fix.pr_state === 'draft')
}

/** The request with the @cursor mention removed, or a reply when it cannot be stored. */
function requestText(body: string): { kind: 'ask'; text: string } | { kind: 'reply'; text: string } {
  const parsed = parsePersonAnswer(body)
  if (!parsed.ok) {
    return { kind: 'reply', text: `That comment is longer than ${PERSON_ANSWER_MAX} characters, so Mushi did not start it. ${STAYS} Shorten it, or use Ask for changes in the console.` }
  }
  const words = (parsed.text ?? '').replace(/@cursor\b/gi, ' ').replace(/\s+/g, ' ').trim()
  if (!words) return { kind: 'reply', text: `Write what to change. ${STAYS}` }
  return { kind: 'ask', text: words }
}

async function findFix(db: Db, prUrl: string): Promise<FixRow | null> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, agent, pr_state, merged_at, commit_sha, external_agent_ref, pr_url')
    .in('pr_url', [...new Set([prUrl, prUrl])])
    .is('combined_into', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  return data as FixRow
}

/**
 * Continue a Mushi-started Cursor pull request from a GitHub @cursor comment,
 * or reply with why that cannot happen. Never throws.
 */
export async function handleGithubCursorComment(
  db: Db,
  payload: GithubCursorCommentPayload,
  io: CursorCommentIo,
): Promise<'ignored' | 'replied' | 'asked'> {
  try {
    if (payload.action !== 'created') return 'ignored'
    if (!payload.issue?.pull_request) return 'ignored'
    if (payload.comment?.user?.type === 'Bot') return 'ignored'
    const body = typeof payload.comment?.body === 'string' ? payload.comment.body : ''
    if (!MENTION.test(body)) return 'ignored'
    const pullHtml = (payload.issue.pull_request as { html_url?: string } | null)?.html_url
    const prUrl = canonicalPrUrl(payload.issue.html_url) ?? canonicalPrUrl(pullHtml)
    if (!prUrl) return 'ignored'
    const fix = await findFix(db, prUrl)
    if (!fix?.project_id) return 'ignored'

    const say = async (text: string): Promise<'replied'> => {
      await io.reply(prUrl, fix.project_id, text)
      return 'replied'
    }
    if (fix.agent !== 'cursor_cloud') {
      return say(`This pull request was not opened by a Cursor run Mushi started, so this comment does not add a commit. ${STAYS}`)
    }
    if (!isOpen(fix)) return say('This pull request is not open, so Mushi does not add a commit.')
    const request = requestText(body)
    if (request.kind === 'reply') return say(request.text)
    if (!(await io.continues(fix.project_id))) {
      return say(`Cursor cannot add a follow-up to a run Mushi started, so this comment does not add a commit. ${STAYS} In Mushi, Ask for changes adds to this pull request when that is on for the app. Start over is the choice that closes it.`)
    }
    if (!fix.report_id) return say(`Mushi could not match this pull request to a report, so it does not add a commit. ${STAYS}`)
    const { data: project, error: ownerErr } = await db.from('projects').select('owner_id').eq('id', fix.project_id).maybeSingle()
    const owner = (project as { owner_id?: string | null } | null)?.owner_id ?? null
    if (ownerErr) return say(`Mushi could not read who owns this app, so it did not start the changes. ${STAYS}`)
    if (!owner || !UUID.test(owner)) return say(`Mushi could not start the changes: this app has no owner on record. ${STAYS}`)

    const key = payerOf(fix.external_agent_ref)
    const head = typeof fix.commit_sha === 'string' && fix.commit_sha.trim() ? fix.commit_sha.trim() : 'pending'
    const { data, error } = await db.rpc('create_fix_change_request', {
      p_project_id: fix.project_id,
      p_fix_id: fix.id,
      p_report_ids: [fix.report_id],
      p_pr_url: canonicalPrUrl(fix.pr_url) ?? prUrl,
      p_body: request.text,
      p_asked_by: owner,
      p_runner: 'cursor_cloud',
      p_head_sha: head,
      p_lane_id: null,
      p_key_id: key.id,
      p_key_kind: key.kind,
    })
    if (error?.code === '23505') return say(`Changes are already being made on this pull request. ${STAYS}`)
    if (error || typeof data !== 'string') return say(`Mushi could not save the changes you asked for. ${STAYS} Try again from Ask for changes in the console.`)
    await io.kick()
    await say('Mushi is adding what you asked for on this branch. The pull request stays open.')
    return 'asked'
  } catch {
    return 'ignored'
  }
}
