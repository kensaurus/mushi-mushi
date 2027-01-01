/**
 * FILE: packages/cli/src/wizard-own-report.ts
 * PURPOSE: The end of the setup wizard: "What is wrong in your app right now?"
 *          The answer goes in as the person's own report, and the diagnosis
 *          is read back and printed. init.ts sends the report; this file asks
 *          the question, waits for the answer and words what came back.
 */

import { setTimeout as sleep } from 'node:timers/promises'
import { consoleUrl } from './console-url.js'
import { CLOUD_API_ENDPOINT, sameOrigin } from './endpoint.js'
import * as p from './prompts.js'
import { apiKeyHeaders } from './sanitize-config.js'

/** The server refuses a shorter or a longer description (reportSubmissionSchema). */
const MIN_CHARS = 20
const MAX_CHARS = 5_000

/** How long the wizard waits for the diagnosis, and how often it looks. */
const WAIT_MS = 30_000
const POLL_MS = 2_000

/** Report states in which no diagnosis has been written yet. */
const WAITING = new Set(['new', 'queued', 'pending', 'submitted'])

const isHosted = (endpoint: string): boolean => sameOrigin(endpoint, CLOUD_API_ENDPOINT)

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return endpoint
  }
}

/** Says where the text goes, then asks. '' = skipped with Enter; null = cancelled. */
export async function askWhatIsWrong(endpoint: string): Promise<string | null> {
  p.log.info(
    (isHosted(endpoint)
      ? 'Want to try it on something real? Mushi Mushi sends your answer to an AI, which reads it. The companies behind it: https://kensaur.us/mushi-mushi/docs/legal/privacy'
      : `Want to try it on something real? Your answer goes to your own server at ${hostOf(endpoint)}, and to the AI you set up there.`) +
      '\nPlease leave out passwords, keys and personal details.\nNothing comes to mind? Press Enter, and a short test report is sent instead.',
  )
  const typed = await p.text({
    message: 'What is wrong in your app right now?',
    placeholder: 'The save button does nothing on my phone',
    validate: (value) => {
      const length = (value ?? '').trim().length
      if (length === 0) return undefined
      if (length < MIN_CHARS) return `A little more, please: at least ${MIN_CHARS} characters. To skip, clear the line and press Enter.`
      return length > MAX_CHARS ? `At most ${MAX_CHARS} characters, please.` : undefined
    },
  })
  return p.isCancel(typed) ? null : (typed ?? '').trim()
}

export type Diagnosis =
  | { kind: 'read'; summary: string; cause: string | null }
  /** The server filed the report without a model's answer. */
  | { kind: 'no-ai' }
  | { kind: 'limit' }
  | { kind: 'timeout' }
  /** The report arrived, but this key can't read it, or there is no text to show. */
  | { kind: 'unreadable' }
  | { kind: 'stopped' }

interface ReportRow {
  status?: string | null
  summary?: string | null
  processing_error?: string | null
  stage2_analysis?: { rootCause?: string | null } | null
}

/** What the stored report says so far; null while the server is still working on it. */
function readDiagnosis(row: ReportRow): Diagnosis | null {
  // The report waits: the server starts its diagnosis once there is room.
  if (row.processing_error?.startsWith('quota_exceeded:')) return { kind: 'limit' }
  if (!row.status || WAITING.has(row.status)) return null
  if (row.processing_error?.startsWith('stage1_llm_unavailable')) return { kind: 'no-ai' }
  const summary = oneLine(row.summary)
  return summary ? { kind: 'read', summary, cause: oneLine(row.stage2_analysis?.rootCause) || null } : { kind: 'unreadable' }
}

/** A model wrote it: kept on one line, so it can't pass for a line of the wizard. Control characters go in prompts.ts. */
const oneLine = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim()

interface ReadAccess {
  endpoint: string
  /** A key that may read reports. The app's own key can only send them. */
  apiKey: string
  projectId: string
}

/** Look at the report until its diagnosis is there or the time is up. Never throws. */
export async function waitForDiagnosis(
  access: ReadAccess,
  reportId: string,
  signal: AbortSignal,
  { waitMs = WAIT_MS, pollMs = POLL_MS }: { waitMs?: number; pollMs?: number } = {},
): Promise<Diagnosis> {
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    try {
      await sleep(Math.min(pollMs, until - Date.now()), undefined, { signal })
      const res = await fetch(`${access.endpoint}/v1/admin/reports/${encodeURIComponent(reportId)}`, {
        headers: apiKeyHeaders(access.apiKey, access.projectId),
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, until - Date.now()))]),
      })
      if (res.status === 401 || res.status === 403 || res.status === 404) return { kind: 'unreadable' }
      const found = res.ok ? readDiagnosis(((await res.json()) as { data?: ReportRow }).data ?? {}) : null
      if (found) return found
    } catch {
      // A dropped connection is worth another look; a Ctrl-C is not.
      if (signal.aborted) return { kind: 'stopped' }
    }
  }
  return { kind: 'timeout' }
}

/** True when the server says no GitHub repo is connected. Any doubt is false: then nothing is claimed. */
export async function githubMissing(access: ReadAccess): Promise<boolean> {
  try {
    const res = await fetch(`${access.endpoint}/v1/admin/projects/${encodeURIComponent(access.projectId)}/preflight`, {
      headers: apiKeyHeaders(access.apiKey, access.projectId),
      signal: AbortSignal.timeout(5_000),
    })
    if (!res.ok) return false
    const body = (await res.json()) as { data?: { checks?: Array<{ key?: string; ready?: boolean }> } }
    return body.data?.checks?.some((c) => c.key === 'github' && c.ready === false) ?? false
  } catch {
    return false
  }
}

/** The lines the wizard prints for what came back. */
export function diagnosisText(
  found: Exclude<Diagnosis, { kind: 'stopped' }>,
  where: { endpoint: string; consoleBase: string; link: string; noGithub: boolean; hasButton: boolean },
): string {
  const { link } = where
  const more = [
    ...(found.kind === 'read' && found.cause ? ['It only had your one sentence to go on.'] : []),
    // A server has no report button.
    ...(where.hasButton ? ['When someone uses the button in your app, it also sees the page and the errors, and a picture if they add one.'] : []),
  ].join(' ')
  switch (found.kind) {
    case 'read':
      return [
        'This is what Mushi Mushi thinks:',
        `What happens: ${found.summary}`,
        found.cause ? `Likely cause: ${found.cause}` : 'Mushi Mushi could not tell the cause from one sentence. That happens.',
        `Full report: ${link}`,
        ...(more ? ['', more] : []),
        ...(where.noGithub
          ? [`It can't name a file yet, because no GitHub repo is connected. Connect one: ${consoleUrl(where.consoleBase, '/integrations/config#platform-card-github')}`]
          : []),
      ].join('\n')
    case 'no-ai':
      return isHosted(where.endpoint)
        ? `Your report arrived, but the AI did not answer. It is here: ${link}`
        : `Your report arrived, but no AI answered on your server. Check its AI key: ${consoleUrl(where.consoleBase, '/settings?tab=byok')}\nThe report is here: ${link}`
    case 'limit':
      return `Your report is saved. This month's diagnoses are used up, so there is no answer yet. You can find the report here: ${link}`
    case 'timeout':
      return `This is taking longer than usual. The answer will be here: ${link}`
    case 'unreadable':
      return `Your report arrived. You can read the answer here: ${link}`
  }
}
