import { fetchWithTimeout } from './http.ts'
import { customerHostFetch } from './inventory-guards.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { attachTraceparent } from './trace.ts'
import { isLinearConnected, linearGql } from './linear.ts'
import { resolveRoutingSecrets } from './routing-secrets.ts'
import { textOnly } from './outbound-text.ts'
import { issueNotice } from './ai-addressed-text.ts'
import { reportForModel, textForModel } from './report-for-model.ts'
import { CLOSING_STATUSES } from './report-close-runs.ts'

const intLog = log.child('integrations')

/** Linear's workflow state types that end an issue. */
const LINEAR_ENDED = ['completed', 'canceled', 'duplicate']

interface IntegrationReport {
  id: string
  summary: string
  description: string
  category: string
  severity: string
  component?: string
}

interface ExternalIssue {
  externalId: string
  url: string
  provider: string
}

interface SyncTargets {
  integrations: Array<{ id: string; integration_type: string; config: unknown }>
  /** Linear connected from the console (OAuth or pasted key) with no
   *  legacy project_integrations row. */
  vaultLinearEnabled: boolean
}

/**
 * Every destination "Sync to destinations" pushes a report to: active
 * project_integrations rows plus vault-backed Linear. One loader for the sync
 * itself and for the count the console shows on the button, so the button
 * never reads "Sync to 0 destinations" while the sync would reach Linear.
 */
async function loadSyncTargets(db: SupabaseClient, projectId: string): Promise<SyncTargets> {
  const { data: rows, error } = await db
    .from('project_integrations')
    .select('id, integration_type, config, is_active')
    .eq('project_id', projectId)
  // Unread is not "none paused": sending now could reach a tracker the team paused.
  if (error) throw new Error(`Could not read the issue trackers: ${error.message}`)
  const integrations = (rows ?? []).filter((i) => i.is_active)

  // Determine which routing providers already have a project_integrations row
  // so we don't create a duplicate when Linear is also in vault-backed settings.
  // A paused row counts: paused Linear gets nothing.
  const existingRoutingTypes = new Set((rows ?? []).map((i) => i.integration_type))

  let vaultLinearEnabled = false
  if (!existingRoutingTypes.has('linear')) {
    const { data: ps } = await db
      .from('project_settings')
      .select('linear_access_token_ref, linear_api_key_ref')
      .eq('project_id', projectId)
      .maybeSingle()
    vaultLinearEnabled = !!(ps?.linear_access_token_ref || ps?.linear_api_key_ref)
  }
  return { integrations, vaultLinearEnabled }
}

/** Provider ids a sync would push this project's reports to, e.g. ['jira', 'linear']. */
export async function listSyncDestinations(db: SupabaseClient, projectId: string): Promise<string[]> {
  const { integrations, vaultLinearEnabled } = await loadSyncTargets(db, projectId)
  const types = integrations.map((i) => i.integration_type)
  return vaultLinearEnabled ? [...types, 'linear'] : types
}

/** Opens the report's issue in every connected tracker and links it, so closing the report closes it (resolveExternalIssue). */
export async function createExternalIssue(
  db: SupabaseClient,
  projectId: string,
  report: IntegrationReport,
  /** Optional W3C traceparent to propagate into BYOK API calls so the
   *  issue creation shows up in the same distributed trace. */
  traceparent?: string,
  /** The report has an issue in Linear already: open one in the other trackers only. */
  opts: { exceptLinear?: boolean } = {},
): Promise<ExternalIssue[]> {
  const targets = await loadSyncTargets(db, projectId)
  const integrations = opts.exceptLinear ? targets.integrations.filter((i) => i.integration_type !== 'linear') : targets.integrations
  const vaultLinearEnabled = targets.vaultLinearEnabled && !opts.exceptLinear

  const tasks = [
    ...integrations.map(async (integration) => {
      const result = await dispatchToProvider(integration.integration_type, integration.config as Record<string, unknown>, report, traceparent, db, projectId)
      if (result) {
        await db.from('project_integrations').update({ last_synced_at: new Date().toISOString() }).eq('id', integration.id)
      }
      return result
    }),
    ...(vaultLinearEnabled ? [dispatchToProvider('linear', {}, report, traceparent, db, projectId)] : []),
  ]

  const settled = await Promise.allSettled(tasks)

  const results: ExternalIssue[] = []
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) results.push(r.value)
    else if (r.status === 'rejected') intLog.error('Dispatch failed', { err: errorForLog(r.reason) })
  }

  // Without the link, closing the report could not close the issue.
  if (results.length > 0) {
    const { error } = await db.from('report_external_issues').insert(
      results.map((issue) => ({
        report_id: report.id,
        project_id: projectId,
        system: issue.provider,
        external_id: issue.externalId,
        external_url: issue.url || null,
      })),
    )
    if (error) intLog.error('Storing the links to the new issues failed', { reportId: report.id, err: errorForLog(error) })
  }

  return results
}

/** How many of the group's Linear issues a new report looks at before it opens its own. */
const SHARED_ISSUES_TRIED = 5

/**
 * Issues for a report that was just triaged. In Linear it shares the issue of
 * a report Mushi Mushi grouped it with, while that issue is open; the other
 * trackers get their own. Completing an issue closes every report linked to
 * it, so a text match is never enough, and any doubt opens a new issue.
 */
export async function openIssuesForNewReport(
  db: SupabaseClient,
  projectId: string,
  report: IntegrationReport,
  traceparent?: string,
): Promise<ExternalIssue[]> {
  const shared = await shareGroupedLinearIssue(db, projectId, report.id).catch((err: unknown) => {
    intLog.warn('Could not look for a Linear issue to share, opening a new one', { reportId: report.id, err: errorForLog(err) })
    return false
  })
  return createExternalIssue(db, projectId, report, traceparent, { exceptLinear: shared })
}

/** Links the report to an open Linear issue of its group. False: there is none to share. */
export async function shareGroupedLinearIssue(db: SupabaseClient, projectId: string, reportId: string): Promise<boolean> {
  if (!(await listSyncDestinations(db, projectId)).includes('linear')) return false
  // Read now: the grouping runs beside the triage, so the row the triage started with can be older.
  const { data: self, error: selfError } = await db.from('reports').select('report_group_id').eq('id', reportId).eq('project_id', projectId).maybeSingle()
  if (selfError) throw new Error(selfError.message)
  if (!self?.report_group_id) return false

  const { data: links, error } = await db
    .from('report_external_issues')
    .select('external_id, external_url, reports!inner(report_group_id)')
    .eq('project_id', projectId)
    .eq('system', 'linear')
    .eq('reports.report_group_id', self.report_group_id)
    .neq('report_id', reportId)
    .is('resolved_at', null)
    .order('created_at')
    .limit(SHARED_ISSUES_TRIED)
  if (error) throw new Error(error.message)

  for (const externalId of new Set((links ?? []).map((l) => l.external_id as string))) {
    // Linear says whether the issue is open: a canceled one leaves no trace in the link.
    const { issue } = await linearGql<{ issue: { archivedAt: string | null; state: { type: string } } }>(
      db,
      projectId,
      'query Issue($id: String!) { issue(id: $id) { archivedAt state { type } } }',
      { id: externalId },
    )
    if (issue.archivedAt || LINEAR_ENDED.includes(issue.state.type)) continue
    const { error: linkError } = await db.from('report_external_issues').insert({
      report_id: reportId,
      project_id: projectId,
      system: 'linear',
      external_id: externalId,
      external_url: links!.find((l) => l.external_id === externalId)?.external_url ?? null,
    })
    if (linkError && linkError.code !== '23505') throw new Error(linkError.message)
    intLog.info('Report shares the Linear issue of its group', { reportId, projectId, linearIssue: externalId })
    return true
  }
  return false
}

/** False: closed as fixed. */
type Dismissed = boolean | 'duplicate_of_fixed'

/**
 * Closes the issues linked to a report that was just marked fixed, in each
 * tracker. A link that is resolved is done, except in Linear: the report can
 * have been reopened, or its issue left open for another report. Pass
 * `endedInLinear` when Linear itself closed the report, and `dismissed` when
 * the report was dismissed: that moves a Linear issue only when no linked
 * report is open any more and another one was fixed. An issue is completed by
 * a dismissal only when somebody decided about the bug itself, so a report set
 * aside (too old, over the cap) and a finding that moved to another app do not
 * call this (dismissalDecidesBug). A duplicate does only when the report it is
 * the same as is fixed: `duplicate_of_fixed`, which stands for the fixed one.
 */
export async function resolveExternalIssue(
  reportId: string,
  projectId: string,
  db: SupabaseClient,
  opts: { endedInLinear?: boolean; dismissed?: Dismissed } = {},
): Promise<void> {
  // Scoped to projectId: the provider configs below come from that project,
  // so a report from another project must never be resolved with them.
  const { data: links, error } = await db
    .from('report_external_issues')
    .select('id, system, external_id, resolved_at')
    .eq('report_id', reportId)
    .eq('project_id', projectId)

  if (error) {
    intLog.error('resolveExternalIssue: query failed', { reportId, err: errorForLog(error) })
    return
  }
  // Sentry links by numeric issue id came from Sentry itself and are resolved
  // by sentry-resolve-back.ts with the project's Sentry token; only the legacy
  // outbound-plugin links are this function's job.
  const openIssues = (links ?? []).filter((l) => (l.system === 'linear' ? !l.resolved_at || !opts.endedInLinear : !l.resolved_at && !opts.dismissed))
  const legacy = openIssues.filter((r: { system: string; external_id: string }) => !(r.system === 'sentry' && /^\d+$/.test(r.external_id)))
  if (legacy.length === 0) return

  const systems = [...new Set(legacy.map((r: { system: string }) => r.system))]

  const { data: integrations, error: integrationsError } = await db
    .from('project_integrations')
    .select('integration_type, config, is_active')
    .eq('project_id', projectId)
    .in('integration_type', systems)
  if (integrationsError) {
    intLog.error('resolveExternalIssue: reading the integrations failed', { reportId, err: errorForLog(integrationsError) })
    return
  }

  const configBySystem = new Map<string, Record<string, unknown>>()
  // Linear connected on the Integrations page has no row here (loadSyncTargets);
  // linearGql finds its credentials. A row that is there and paused stays paused.
  if (systems.includes('linear') && !(integrations ?? []).some((i) => i.integration_type === 'linear') && (await isLinearConnected(db, projectId))) {
    configBySystem.set('linear', {})
  }
  for (const intg of integrations ?? []) {
    if (!intg.is_active) continue
    // Tokens live in Vault as `vault://` refs; the provider needs the value.
    configBySystem.set(
      intg.integration_type as string,
      await resolveRoutingSecrets(db, intg.config as Record<string, unknown>),
    )
  }

  for (const issue of legacy) {
    const config = configBySystem.get(issue.system as string)
    if (!config) {
      intLog.warn('resolveExternalIssue: no active integration config', {
        system: issue.system,
        reportId,
      })
      continue
    }
    try {
      intLog.info('resolveExternalIssue: resolving', {
        system: issue.system,
        externalId: issue.external_id,
        reportId,
      })
      const done = await resolveForProvider(
        issue.system as string,
        issue.external_id as string,
        config,
        reportId,
        db,
        projectId,
        opts.dismissed ?? false,
      )
      if (done === 'left') continue
      await db
        .from('report_external_issues')
        .update({ resolved_at: new Date().toISOString() })
        .eq('id', issue.id)
      intLog.info('resolveExternalIssue: resolved', {
        system: issue.system,
        externalId: issue.external_id,
        reportId,
      })
    } catch (err) {
      intLog.error('resolveExternalIssue: failed', {
        system: issue.system,
        externalId: issue.external_id,
        reportId,
        err: errorForLog(err),
      })
    }
  }
}

async function resolveForProvider(
  system: string,
  externalId: string,
  config: Record<string, unknown>,
  reportId: string,
  db: SupabaseClient,
  projectId: string,
  dismissed: Dismissed,
): Promise<void | 'left'> {
  switch (system) {
    case 'jira': return resolveJiraIssue(config, externalId)
    case 'linear': return resolveLinearIssue(db, projectId, config, externalId, reportId, dismissed)
    case 'github': return resolveGitHubIssue(config, externalId)
    case 'pagerduty': return resolvePagerDutyAlert(config, externalId)
    case 'sentry': return resolveSentryIssue(config, externalId, reportId)
    default:
      intLog.warn('resolveExternalIssue: unknown system, skipping', { system })
  }
}

async function resolveJiraIssue(config: Record<string, unknown>, externalId: string): Promise<void> {
  const transitionId = Deno.env.get('JIRA_DONE_TRANSITION_ID') ?? '31'
  const res = await customerHostFetch(`${config.baseUrl}/rest/api/2/issue/${externalId}/transitions`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${btoa(`${config.email}:${config.apiToken}`)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ transition: { id: transitionId } }),
  })
  if (!res.ok) throw new Error(`Jira transition failed: ${res.status} ${await res.text()}`)
}

/** Whether another report linked to this Linear issue is still open, or was fixed. Throws when that cannot be read. */
async function hasOtherReport(state: 'open' | 'fixed', db: SupabaseClient, projectId: string, reportId: string, issueIds: string[]): Promise<boolean> {
  const others = db
    .from('report_external_issues')
    .select('report_id, reports!inner(status)')
    .eq('project_id', projectId)
    .eq('system', 'linear')
    .in('external_id', issueIds)
    .neq('report_id', reportId)
  const { data, error } = await (
    state === 'open'
      ? others.not('reports.status', 'in', `(${[...CLOSING_STATUSES].join(',')})`)
      : others.in('reports.status', [...CLOSING_STATUSES].filter((s) => s !== 'dismissed'))
  ).limit(1)
  if (error) throw new Error(`Reading the other reports of the issue failed, it stays open: ${error.message}`)
  return (data ?? []).length > 0
}

/**
 * Completes the issue, unless another report linked to it is still open: the last one completes it.
 * A dismissed report completes it only when another linked report, or the one it is a duplicate of,
 * was fixed; 'left' when it did nothing.
 */
async function resolveLinearIssue(
  db: SupabaseClient,
  projectId: string,
  /** Legacy routing config from project_integrations.config — used as fallback if no vault creds. */
  config: Record<string, unknown>,
  externalId: string,
  reportId: string,
  dismissed: Dismissed,
): Promise<void | 'left'> {
  // One read for the issue and its team's states. Linear's issue(id:) takes the
  // key (ENG-5) as well as the UUID, and fails when there is no such issue.
  // linearGql() resolves credentials from project_settings (vault-backed OAuth
  // token or API key); falls back to env LINEAR_API_KEY if neither is set.
  // Only if linearGql throws due to missing credentials AND a legacy apiKey
  // exists in the routing config do we fall back to a direct fetch.
  const doLookupAndResolve = async (
    gql: <T>(q: string, v?: Record<string, unknown>) => Promise<T>,
  ): Promise<void | 'left'> => {
    type LookupData = {
      issue: {
        id: string
        identifier: string
        state: { type: string }
        team: { states: { nodes: Array<{ id: string; name: string; type: string }> } }
      }
    }
    const { issue } = await gql<LookupData>(
      `query Issue($id: String!) {
        issue(id: $id) {
          id
          identifier
          state { type }
          team { states { nodes { id name type } } }
        }
      }`,
      { id: externalId },
    )
    // Ended in Linear already: it keeps the state the team gave it.
    if (LINEAR_ENDED.includes(issue.state.type)) return

    // A link holds the issue's key or its id, whichever opened it.
    const issueIds = [externalId, issue.identifier, issue.id]
    const otherOpen = await hasOtherReport('open', db, projectId, reportId, issueIds)
    if (dismissed && (otherOpen || (dismissed !== 'duplicate_of_fixed' && !(await hasOtherReport('fixed', db, projectId, reportId, issueIds))))) return 'left'
    if (otherOpen) {
      intLog.info('The Linear issue stays open, another report linked to it is open', { projectId, reportId, linearIssue: issue.identifier })
      await gql(
        `mutation CommentCreate($input: CommentCreateInput!) {
          commentCreate(input: $input) { success }
        }`,
        { input: { issueId: issue.id, body: 'One of the Mushi Mushi reports linked to this issue is fixed. Another one is still open, so the issue stays open.' } },
      ).catch((err: unknown) => intLog.warn('The comment in Linear was not saved', { projectId, reportId, err: errorForLog(err) }))
      return
    }

    const states = issue.team.states.nodes
    const doneState = states.find((s) => s.type === 'completed' || s.name.toLowerCase() === 'done')
    if (!doneState) throw new Error(`Linear: no completed state found for team`)

    type UpdateData = { issueUpdate: { success: boolean } }
    const updateData = await gql<UpdateData>(
      `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success }
      }`,
      { id: issue.id, input: { stateId: doneState.id } },
    )
    if (!updateData.issueUpdate?.success) {
      throw new Error(`Linear: issueUpdate returned success=false for ${externalId}`)
    }
  }

  // Try vault-backed credentials first (project_settings)
  try {
    return await doLookupAndResolve((q, v) => linearGql(db, projectId, q, v ?? {}))
  } catch (err) {
    // If there are vault credentials but they fail (e.g. expired token), rethrow.
    // Only fall back to legacy config.apiKey for the "no vault credentials" case.
    const msg = String(err)
    if (!msg.includes('No Linear credentials configured') || !config.apiKey) {
      throw err
    }
  }

  // Legacy fallback: use plaintext apiKey from project_integrations.config
  log.warn('Linear: falling back to legacy project_integrations.config.apiKey', { projectId })
  const headers = {
    Authorization: String(config.apiKey),
    'Content-Type': 'application/json',
  }
  const legacyGql = async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
    const res = await fetchWithTimeout('https://api.linear.app/graphql', {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables }),
    })
    if (!res.ok) {
      throw new Error(`Linear API HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
    const json = await res.json() as { data?: T; errors?: Array<{ message: string }> }
    if (json.errors?.length) {
      throw new Error(`Linear GraphQL error: ${json.errors.map((e) => e.message).join('; ')}`)
    }
    if (!json.data) throw new Error('Linear GraphQL: no data in response')
    return json.data
  }
  return await doLookupAndResolve(legacyGql)
}

async function resolveGitHubIssue(config: Record<string, unknown>, externalId: string): Promise<void> {
  const res = await fetchWithTimeout(
    `https://api.github.com/repos/${config.owner}/${config.repo}/issues/${externalId}`,
    {
      method: 'PATCH',
      headers: {
        'Authorization': `token ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ state: 'closed' }),
    },
  )
  if (!res.ok) throw new Error(`GitHub close failed: ${res.status} ${await res.text()}`)
}

async function resolvePagerDutyAlert(config: Record<string, unknown>, externalId: string): Promise<void> {
  const res = await fetchWithTimeout('https://events.pagerduty.com/v2/enqueue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routing_key: config.routingKey,
      event_action: 'resolve',
      dedup_key: externalId,
    }),
  })
  if (!res.ok) throw new Error(`PagerDuty resolve failed: ${res.status} ${await res.text()}`)
}

async function resolveSentryIssue(
  config: Record<string, unknown>,
  _externalId: string,
  reportId: string,
): Promise<void> {
  if (!config.authToken || !config.orgSlug || !config.projectSlug) {
    intLog.warn('resolveExternalIssue: Sentry config missing authToken/orgSlug/projectSlug', { reportId })
    return
  }
  // Match by the tag fingerprint we set on capture (mirrors plugin-sentry resolveIssue).
  const query = encodeURIComponent(`mushi.report_id:${reportId}`)
  const url = `https://sentry.io/api/0/projects/${config.orgSlug}/${config.projectSlug}/issues/?query=${query}`
  const res = await fetchWithTimeout(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.authToken}`,
    },
    body: JSON.stringify({ status: 'resolved' }),
  })
  if (!res.ok && res.status !== 404) {
    throw new Error(`Sentry resolve failed: ${res.status} ${await res.text()}`)
  }
}

async function dispatchToProvider(
  type: string,
  config: Record<string, unknown>,
  report: IntegrationReport,
  traceparent: string | undefined,
  db: SupabaseClient,
  projectId: string,
): Promise<ExternalIssue | null> {
  // Tokens live in Vault as `vault://` refs; the provider needs the value.
  config = await resolveRoutingSecrets(db, config)
  // Our line is about the stored text; the issue shows the cleaned one.
  const clean = { ...reportForModel(report), component: report.component && textForModel(report.component) }
  switch (type) {
    case 'jira': return createJiraIssue(config, clean, issueNotice(report.description), traceparent)
    // About the part the issue shows, so nobody looks for something that was cut off.
    case 'linear': return createLinearIssue(db, projectId, config, clean, issueNotice(report.description.slice(0, 500)), traceparent)
    case 'github': return createGitHubIssue(config, clean, issueNotice(report.description), traceparent)
    case 'pagerduty': return triggerPagerDuty(config, clean, traceparent)
    default: return null
  }
}

/** Mushi Mushi's own line first, then what the report says. */
const withNotice = (notice: string, text: string): string => (notice ? `${notice}\n\n${text}` : text)

async function createJiraIssue(config: Record<string, unknown>, report: IntegrationReport, notice: string, traceparent?: string): Promise<ExternalIssue> {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  const res = await customerHostFetch(`${config.baseUrl}/rest/api/3/issue`, {
    method: 'POST',
    headers: attachTraceparent({
      'Authorization': `Basic ${btoa(`${config.email}:${config.apiToken}`)}`,
      'Content-Type': 'application/json',
    }, traceparent),
    body: JSON.stringify({
      fields: {
        project: { key: config.projectKey },
        summary: `[Mushi Mushi] ${report.summary}`,
        description: { type: 'doc', version: 1, content: [...(notice ? [paragraph(notice)] : []), paragraph(report.description)] },
        issuetype: { name: 'Bug' },
        priority: { name: mapSeverityToJira(report.severity) },
      },
    }),
  })
  if (!res.ok) throw new Error(`Jira issue not created: ${res.status} ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  return { externalId: data.key, url: `${config.baseUrl}/browse/${data.key}`, provider: 'jira' }
}

async function createLinearIssue(
  db: SupabaseClient,
  projectId: string,
  /** Legacy routing config from project_integrations.config — used as fallback. */
  config: Record<string, unknown>,
  report: IntegrationReport,
  notice: string,
  traceparent?: string,
): Promise<ExternalIssue> {
  // Resolve teamId: prefer project_settings column over legacy config
  const { data: ps } = await db
    .from('project_settings')
    .select('linear_team_id')
    .eq('project_id', projectId)
    .maybeSingle()
  const teamId = String(ps?.linear_team_id || config.teamId || '').trim()
  if (!teamId) throw new Error('Linear team not configured for this project')

  const MUTATION = `mutation CreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) { success issue { id identifier url } }
  }`
  const variables = {
    input: {
      title: `[Mushi Mushi] ${report.summary}`,
      // Cleaning can shorten the text, so more of it fits: look at what is shown too.
      description: withNotice(notice || issueNotice(report.description.slice(0, 500)), textOnly(report.description).slice(0, 500)),
      teamId,
      priority: mapSeverityToLinear(report.severity),
    },
  }

  // Try vault-backed credentials first
  try {
    type CreateData = { issueCreate: { success: boolean; issue: { id: string; identifier: string; url: string } | null } }
    const data = await linearGql<CreateData>(db, projectId, MUTATION, variables)
    const issue = data.issueCreate?.issue
    if (!data.issueCreate?.success || !issue?.identifier || !issue.url) {
      throw new Error('Linear issueCreate returned no issue')
    }
    return { externalId: issue.identifier, url: issue.url, provider: 'linear' }
  } catch (err) {
    const msg = String(err)
    if (!msg.includes('No Linear credentials configured') || !config.apiKey) throw err
  }

  // Legacy fallback: use plaintext apiKey from project_integrations.config
  log.warn('Linear: falling back to legacy project_integrations.config.apiKey for issue creation', { projectId })
  const res = await fetchWithTimeout('https://api.linear.app/graphql', {
    method: 'POST',
    headers: attachTraceparent({
      Authorization: String(config.apiKey),
      'Content-Type': 'application/json',
    }, traceparent),
    body: JSON.stringify({ query: MUTATION, variables }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Linear API HTTP ${res.status}: ${text.slice(0, 300)}`)
  }
  const data = await res.json() as {
    data?: { issueCreate?: { success?: boolean; issue?: { identifier?: string; url?: string } | null } }
    errors?: Array<{ message: string }>
  }
  if (data.errors?.length) {
    throw new Error(`Linear GraphQL error: ${data.errors.map((e) => e.message).join('; ')}`)
  }
  const issue = data.data?.issueCreate?.issue
  if (!data.data?.issueCreate?.success || !issue?.identifier || !issue.url) {
    throw new Error('Linear issueCreate returned no issue')
  }
  return { externalId: issue.identifier, url: issue.url, provider: 'linear' }
}

async function createGitHubIssue(config: Record<string, unknown>, report: IntegrationReport, notice: string, traceparent?: string): Promise<ExternalIssue> {
  const res = await fetchWithTimeout(`https://api.github.com/repos/${config.owner}/${config.repo}/issues`, {
    method: 'POST',
    headers: attachTraceparent({
      'Authorization': `token ${config.token}`,
      'Content-Type': 'application/json',
    }, traceparent),
    body: JSON.stringify({
      title: `[Mushi Mushi] ${report.summary}`,
      body: withNotice(notice, `**Category**: ${report.category}\n**Severity**: ${report.severity}\n**Component**: ${textOnly(report.component ?? 'unknown')}\n\n${textOnly(report.description)}`),
      labels: ['mushi-report', `severity:${report.severity}`],
    }),
  })
  const data = await res.json()
  return { externalId: String(data.number), url: data.html_url, provider: 'github' }
}

async function triggerPagerDuty(config: Record<string, unknown>, report: IntegrationReport, traceparent?: string): Promise<ExternalIssue | null> {
  if (report.severity !== 'critical') return null

  const res = await fetchWithTimeout('https://events.pagerduty.com/v2/enqueue', {
    method: 'POST',
    headers: attachTraceparent({ 'Content-Type': 'application/json' }, traceparent),
    body: JSON.stringify({
      routing_key: config.routingKey,
      event_action: 'trigger',
      payload: {
        summary: `[Mushi Mushi Critical] ${report.summary}`,
        severity: 'critical',
        source: 'mushi-mushi',
        custom_details: { category: report.category, component: report.component, reportId: report.id },
      },
    }),
  })
  const data = await res.json()
  return { externalId: data.dedup_key ?? '', url: '', provider: 'pagerduty' }
}

function mapSeverityToJira(severity: string): string {
  const map: Record<string, string> = { critical: 'Highest', high: 'High', medium: 'Medium', low: 'Low' }
  return map[severity] ?? 'Medium'
}

function mapSeverityToLinear(severity: string): number {
  const map: Record<string, number> = { critical: 1, high: 2, medium: 3, low: 4 }
  return map[severity] ?? 3
}
