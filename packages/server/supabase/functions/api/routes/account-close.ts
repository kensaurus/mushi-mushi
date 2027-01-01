/**
 * FILE: packages/server/supabase/functions/api/routes/account-close.ts
 * PURPOSE: A person closes their own account. Signed-in person only.
 *            GET  /v1/admin/me/close   what would go, what stays, and what blocks it
 *            GET  /v1/admin/me/export  "Download my data first", one page at a time
 *            POST /v1/admin/me/close   { confirm_email }
 *
 * Teams only they belong to are deleted, every app through deleteProjectCompletely. They leave
 * teams with other members, and those keep working. Leaving a team is one membership delete, and
 * the database does the rest in that delete's transaction (20261212600300, MB-106): apps they
 * created and keys acting as them go to the team's owner (keys cascade with their owner, so the
 * app's report button would otherwise stop); keys they made that also send reports keep only that;
 * their other keys are revoked. A team they are not in but still own a published app or a report
 * key in has no membership row, so that handover is done here, to the same heir (team_heir).
 * Every key of theirs still active at the end is revoked. What belongs to a team that stays,
 * stays, with the link to the person set to null (20261212500000); only their own things go
 * (lead, 2026-12-07). Their workers and their own AI keys go, so the dialog names each team that
 * loses one, and its owners get one email.
 *
 * The sign-in goes last. Anything that stops it earlier leaves an account that still works, and the
 * same call again finishes. Old access tokens are checked without the auth server, so one can live up
 * to an hour; with no memberships left it reaches nothing.
 */
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { emailProviderConfigured, sendTransactionalEmail } from '../../_shared/email.ts';
import { instanceMode } from '../../_shared/instance-mode.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { LIVE_SUBSCRIPTION_STATUSES } from '../../_shared/org-billing.ts';
import { signScreenshotLinks } from '../../_shared/report-objects.ts';
import { ownSupportEmail, SERVER_PERSON } from '../../_shared/support.ts';
import { deleteProjectCompletely, type DeletableProject } from '../project-delete.ts';
import { dbError } from '../shared.ts';

type Db = ReturnType<typeof getServiceClient>;
type Row = Record<string, unknown>;

/** Leave time for the last app's own limits inside the edge function's 150 s. */
const TIME_BUDGET_MS = 60_000;
const EXPORT_PAGE = 200;
/** A gift card still on its way: its record must not go before it is paid or cancelled. */
const OPEN_REDEMPTIONS = ['pending', 'processing', 'withheld'];

interface Blocker {
  code: 'PLAN_ACTIVE' | 'ONLY_OWNER' | 'LEGAL_HOLD' | 'PUBLIC_DEMO_PROJECT' | 'GIFT_CARD_PENDING';
  message: string;
}

interface ClosePlan {
  apps: DeletableProject[];
  reports: number;
  /** Teams that go: nobody else is in them. */
  deleteTeams: Array<{ id: string; name: string }>;
  /**
   * Teams that stay, and the owner who takes over what was theirs. `member: false` is a team they
   * are not in that still has a published app or a report key in their name.
   */
  leaveTeams: Array<{ id: string; name: string; heir: string | null; others: number; member: boolean; owners: string[] }>;
  /**
   * What a team that stays loses because it was the person's own (their workers, their AI key),
   * shown before they confirm, and sent once to the team's owners after the close.
   */
  losses: Array<{ teamId: string; team: string; owners: string[]; lines: string[] }>;
  blockers: Blocker[];
}

/** Rows or a thrown error: nothing here may guess from a failed read. */
async function rows<T = Row>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}
async function done(query: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
  const { error } = await query;
  if (error) throw new Error(error.message);
}

const list = (names: string[]) => names.map((n) => `"${n}"`).join(', ');

/**
 * Who takes over from this person in a team: the database's team_heir (20261212600300), the one
 * definition the membership delete's trigger uses too, so published apps and invitations go to the
 * same owner as the apps and keys. A failed read stops the close (the caller answers 500).
 */
async function teamHeir(db: Db, teamId: string, userId: string): Promise<string | null> {
  const { data, error } = await db.rpc('team_heir', { p_org: teamId, p_user: userId });
  if (error) throw new Error(`team_heir: ${error.message}`);
  return typeof data === 'string' && data ? data : null;
}

async function planClose(db: Db, userId: string): Promise<ClosePlan> {
  const mine = await rows<{ organization_id: string; role: string }>(db.from('organization_members').select('organization_id, role').eq('user_id', userId));
  const owned = await rows<{ id: string }>(db.from('organizations').select('id').eq('owner_id', userId));
  const teamIds = [...new Set([...mine.map((m) => m.organization_id), ...owned.map((o) => o.id)])];
  const [teams, members] = teamIds.length
    ? await Promise.all([
        rows<{ id: string; name: string; owner_id: string }>(db.from('organizations').select('id, name, owner_id').in('id', teamIds)),
        rows<{ organization_id: string; user_id: string; role: string }>(db.from('organization_members').select('organization_id, user_id, role').in('organization_id', teamIds)),
      ])
    : [[], []];

  const plan: ClosePlan = { apps: [], reports: 0, deleteTeams: [], leaveTeams: [], losses: [], blockers: [] };
  const onlyOwner: string[] = [];
  for (const team of teams) {
    const others = members.filter((m) => m.organization_id === team.id && m.user_id !== userId);
    if (others.length === 0) {
      plan.deleteTeams.push(team);
      continue;
    }
    const otherOwner = others.find((m) => m.role === 'owner')?.user_id ?? null;
    const isOwner = team.owner_id === userId || mine.some((m) => m.organization_id === team.id && m.role === 'owner');
    // The last owner's membership cannot go (guard_last_organization_owner), so that is a blocker.
    if (!otherOwner && isOwner) onlyOwner.push(team.name);
    // The same heir the membership delete's trigger hands apps and keys to (MB-106).
    const heir = await teamHeir(db, team.id, userId);
    const owners = [...new Set([...others.filter((m) => m.role === 'owner').map((m) => m.user_id), ...(team.owner_id !== userId ? [team.owner_id] : [])])];
    plan.leaveTeams.push({ id: team.id, name: team.name, heir, others: others.length, member: true, owners });
  }
  // published_apps.owner_user_id blocks the delete, and a report key goes with its owner, so the
  // ones in teams they are not in go to that team's owner too.
  const outside = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => !!id && !teamIds.includes(id)))];
  const published = await rows<{ organization_id: string }>(db.from('published_apps').select('organization_id').eq('owner_user_id', userId));
  const keyApps = [...new Set((await rows<{ project_id: string | null; scopes: string[] | null }>(db.from('project_api_keys').select('project_id, scopes').eq('owner_user_id', userId).eq('is_active', true)))
    .filter((k) => k.project_id && k.scopes?.includes('report:write'))
    .map((k) => k.project_id as string))];
  const keyTeams = keyApps.length
    ? (await rows<{ organization_id: string | null }>(db.from('projects').select('organization_id').in('id', keyApps))).map((p) => p.organization_id)
    : [];
  const strayTeams = outside([...published.map((p) => p.organization_id), ...keyTeams]);
  if (strayTeams.length) {
    for (const team of await rows<{ id: string; name: string; owner_id: string }>(db.from('organizations').select('id, name, owner_id').in('id', strayTeams))) {
      if (team.owner_id !== userId) plan.leaveTeams.push({ id: team.id, name: team.name, heir: (await teamHeir(db, team.id, userId)) ?? team.owner_id, others: 0, member: false, owners: [team.owner_id] });
    }
  }

  const APP = 'id, slug, name, organization_id';
  const goneIds = plan.deleteTeams.map((t) => t.id);
  plan.apps = [
    ...(goneIds.length ? await rows<DeletableProject>(db.from('projects').select(APP).in('organization_id', goneIds)) : []),
    // Apps from before teams existed belong to the person directly.
    ...(await rows<DeletableProject>(db.from('projects').select(APP).eq('owner_id', userId).is('organization_id', null))),
  ];
  const appIds = plan.apps.map((a) => a.id);
  const named = (ids: Set<string>) => plan.apps.filter((a) => ids.has(a.id)).map((a) => a.name);

  if (onlyOwner.length) plan.blockers.push({ code: 'ONLY_OWNER', message: `You are the only owner of ${list(onlyOwner)}, and other people are in it. Make someone else an owner under Team first.` });
  if (goneIds.length) {
    const live = await rows(db.from('billing_subscriptions').select('status').in('organization_id', goneIds).in('status', [...LIVE_SUBSCRIPTION_STATUSES]));
    if (live.length) plan.blockers.push({ code: 'PLAN_ACTIVE', message: 'You have a paid plan. Cancel it under Billing → Manage first. You can close your account once it has ended.' });
  }
  if (appIds.length) {
    const { count, error } = await db.from('reports').select('id', { count: 'exact', head: true }).in('project_id', appIds);
    if (error) throw new Error(error.message);
    plan.reports = count ?? 0;
    const held = named(new Set((await rows<{ project_id: string }>(db.from('project_retention_policies').select('project_id').in('project_id', appIds).eq('legal_hold', true))).map((r) => r.project_id)));
    if (held.length) plan.blockers.push({ code: 'LEGAL_HOLD', message: `${list(held)} is on legal hold, so its data must be kept. End the hold under Compliance first.` });
    const demo = named(new Set((await rows<{ value: string }>(db.from('mushi_runtime_config').select('value').eq('key', 'demo_project_id'))).map((r) => r.value)));
    if (demo.length) plan.blockers.push({ code: 'PUBLIC_DEMO_PROJECT', message: `${list(demo)} is the public demo app, so it cannot be deleted.` });
  }
  const testers = await rows<{ id: string }>(db.from('mushi_testers').select('id').eq('auth_user_id', userId));
  if (testers.length) {
    const open = await rows(db.from('tester_redemptions').select('id').in('tester_id', testers.map((t) => t.id)).in('status', OPEN_REDEMPTIONS));
    if (open.length) plan.blockers.push({ code: 'GIFT_CARD_PENDING', message: 'A gift card you redeemed as a tester is still on its way. Close your account once it has arrived.' });
  }
  plan.losses = await teamLosses(db, userId, plan.leaveTeams);
  return plan;
}

/**
 * The person's own things that teams which stay were using: a worker they registered stops for
 * that team's apps, and review follow-ups that use their own Cursor key turn off.
 */
async function teamLosses(db: Db, userId: string, teams: ClosePlan['leaveTeams']): Promise<ClosePlan['losses']> {
  if (!teams.length) return [];
  const teamIds = teams.map((t) => t.id);
  const lines = new Map<string, string[]>();
  const add = (teamId: string, line: string) => {
    const list = lines.get(teamId) ?? [];
    if (!list.includes(line)) list.push(line);
    lines.set(teamId, list);
  };
  const hosts = await rows<{ id: string; hostname: string }>(db.from('work_hosts').select('id, hostname').eq('owner_user_id', userId).is('revoked_at', null));
  if (hosts.length) {
    const lanes = await rows<{ host_id: string; project_id: string }>(db.from('work_lanes').select('host_id, project_id').in('host_id', hosts.map((h) => h.id)));
    const apps = lanes.length
      ? await rows<{ id: string; organization_id: string | null }>(db.from('projects').select('id, organization_id').in('id', [...new Set(lanes.map((l) => l.project_id))]))
      : [];
    for (const lane of lanes) {
      const team = apps.find((a) => a.id === lane.project_id)?.organization_id;
      const host = hosts.find((h) => h.id === lane.host_id);
      if (team && host && teamIds.includes(team)) add(team, `The worker "${host.hostname}" stops.`);
    }
  }
  const keys = (await rows<{ id: string }>(db.from('byok_keys').select('id').eq('owner_user_id', userId))).map((k) => k.id);
  if (keys.length) {
    const followUps = await rows<{ id: string }>(db.from('organizations').select('id').in('id', teamIds).eq('review_followup_enabled', true).in('review_followup_key_id', keys));
    for (const org of followUps) add(org.id, 'Review follow-ups turn off: they use your own Cursor key.');
  }
  return teams.filter((t) => lines.has(t.id)).map((t) => ({ teamId: t.id, team: t.name, owners: t.owners, lines: lines.get(t.id)! }));
}

/** Hand a team over before its leaver's account takes their rows along. */
async function leaveTeam(db: Db, userId: string, team: ClosePlan['leaveTeams'][number]): Promise<void> {
  if (team.heir) {
    await done(db.from('organizations').update({ owner_id: team.heir }).eq('id', team.id).eq('owner_id', userId));
    await done(db.from('published_apps').update({ owner_user_id: team.heir }).eq('organization_id', team.id).eq('owner_user_id', userId));
    // A team they are in: the membership delete below runs trg_team_member_removed, which hands apps
    // and keys to the owner_id set above. A team they are not in has no row to delete, so here.
    if (!team.member) {
      await done(db.from('projects').update({ owner_id: team.heir }).eq('organization_id', team.id).eq('owner_id', userId));
      const apps = (await rows<{ id: string }>(db.from('projects').select('id').eq('organization_id', team.id))).map((p) => p.id);
      const keys = apps.length
        ? await rows<{ id: string; scopes: string[] | null }>(db.from('project_api_keys').select('id, scopes').eq('owner_user_id', userId).eq('is_active', true).in('project_id', apps))
        : [];
      const sdk = keys.filter((k) => k.scopes?.includes('report:write')).map((k) => k.id);
      if (sdk.length) await done(db.from('project_api_keys').update({ owner_user_id: team.heir, scopes: ['report:write'] }).in('id', sdk));
    }
  }
  // Invitations they sent stay valid, sent in the owner's name (20261212500000 keeps the rest with no sender).
  if (team.heir) await done(db.from('invitations').update({ invited_by: team.heir }).eq('organization_id', team.id).eq('invited_by', userId).is('accepted_at', null).is('revoked_at', null));
  await done(db.from('organization_members').delete().eq('organization_id', team.id).eq('user_id', userId));
}

async function closeAccount(c: Context): Promise<Response> {
  const userId = c.get('userId') as string;
  const db = getServiceClient();
  const started = Date.now();
  const body = (await c.req.json().catch(() => ({}))) as { confirm_email?: unknown };
  const { data: account, error: userErr } = await db.auth.admin.getUserById(userId);
  const email = account?.user?.email ?? null;
  if (userErr || !email) return dbError(c as never, { message: userErr?.message ?? 'account has no email' });
  if (typeof body.confirm_email !== 'string' || body.confirm_email.trim().toLowerCase() !== email.toLowerCase()) {
    return c.json({ ok: false, error: { code: 'CONFIRM_EMAIL_MISMATCH', message: "Type your account's email address to confirm. Nothing was deleted." } }, 400);
  }

  let plan: ClosePlan;
  try {
    plan = await planClose(db, userId);
  } catch (err) {
    return dbError(c as never, { message: String(err) });
  }
  if (plan.blockers.length) return c.json({ ok: false, error: { code: plan.blockers[0].code, message: plan.blockers[0].message } }, 409);

  for (const [i, app] of plan.apps.entries()) {
    if (i > 0 && Date.now() - started > TIME_BUDGET_MS) return c.json({ ok: true, data: { closed: false, apps_left: plan.apps.length - i } }, 202);
    const gone = await deleteProjectCompletely(c, db, app);
    if (gone instanceof Response) return gone;
  }

  try {
    for (const team of plan.deleteTeams) await done(db.from('organizations').delete().eq('id', team.id));
    for (const team of plan.leaveTeams) await leaveTeam(db, userId, team);
    // What Mushi Mushi itself recorded about the person's use of the console.
    for (const p of await rows<{ id: string }>(db.from('end_users').select('id').eq('external_user_id', userId))) await done(db.rpc('erase_end_user', { p_end_user_id: p.id }));
    await done(db.from('project_api_keys').update({ is_active: false, revoked_at: new Date().toISOString() }).eq('owner_user_id', userId).eq('is_active', true));
    // Intelligence reports they asked for that have not started go; finished ones stay with the team.
    await done(db.from('intelligence_generation_jobs').delete().eq('requested_by', userId).eq('status', 'queued'));
    // These name the person without a cascade, so they would block the delete.
    await done(db.from('byok_audit_log').update({ actor_user_id: null }).eq('actor_user_id', userId));
    await done(db.from('plugin_submissions').update({ reviewed_by: null }).eq('reviewed_by', userId));
    await done(db.from('project_settings').update({ benchmarking_optin_by: null }).eq('benchmarking_optin_by', userId));
    // Every device: deleting the user would end the sessions too, but a failure below must not leave them open.
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { error: outErr } = await db.auth.admin.signOut(token, 'global');
    if (outErr) log.warn('account close: global sign-out failed', { user_id: userId, error: errorForLog(outErr) });
    await done(db.auth.admin.deleteUser(userId));
  } catch (err) {
    const support = ownSupportEmail();
    log.error('account close: stopped', { user_id: userId, error: errorForLog(err) });
    return c.json({ ok: false, error: { code: 'ACCOUNT_CLOSE_FAILED', message: `Your apps are deleted, but your account could not be closed. Sign in and try again, or ${support ? `email ${support}` : `write to ${SERVER_PERSON}`}.` } }, 503);
  }

  // How long copies stay and which invoices are kept are the hosted service's terms, not a self-hosted server's.
  const support = ownSupportEmail();
  const terms = instanceMode() === 'hosted' ? "\n\nCopies in our backups are gone within 7 days, and in our host's backups and logs within 365 days. Invoices are kept as tax law requires." : '';
  const mail = await sendTransactionalEmail({
    to: email,
    subject: 'Your Mushi Mushi account is closed',
    text: `Your Mushi Mushi account is closed. We deleted your sign-in and ${plan.apps.length} app${plan.apps.length === 1 ? '' : 's'} with their reports.${terms}\n\nIf you did not do this, ${support ? `reply to this email or write to ${support}` : `write to ${SERVER_PERSON}`}.`,
    replyTo: support ?? undefined,
    idempotencyKey: `account-closed-${userId}`,
  }).catch((err) => {
    log.warn('account close: confirmation email failed', { error: errorForLog(err) });
    return { ok: false as const };
  });
  await tellTeamOwners(db, email, userId, plan.losses);
  log.info('account.closed', { user_id: userId, apps: plan.apps.length, teams_deleted: plan.deleteTeams.length, teams_left: plan.leaveTeams.length });
  return c.json({ ok: true, data: { closed: true, email_sent: mail.ok } });
}

/** One email to each owner of a team that lost something, after the close went through. */
async function tellTeamOwners(db: Db, closedEmail: string, userId: string, losses: ClosePlan['losses']): Promise<void> {
  const support = ownSupportEmail();
  for (const loss of losses) {
    for (const owner of loss.owners) {
      const { data } = await db.auth.admin.getUserById(owner);
      const to = data?.user?.email;
      if (!to) continue;
      await sendTransactionalEmail({
        to,
        subject: `${closedEmail} closed their Mushi Mushi account`,
        text: `${closedEmail} closed their Mushi Mushi account and left ${loss.team}. What was theirs went with them:\n\n${loss.lines.map((l) => `- ${l}`).join('\n')}\n\nEverything else in ${loss.team} stays. Open the console to register another worker or pick another key.\n\nQuestions: ${support ?? SERVER_PERSON}`,
        replyTo: support ?? undefined,
        idempotencyKey: `account-closed-team-${userId}-${loss.teamId}-${owner}`,
      }).catch((err) => log.warn('account close: team owner email failed', { team_id: loss.teamId, error: errorForLog(err) }));
    }
  }
}

async function previewClose(c: Context): Promise<Response> {
  const db = getServiceClient();
  try {
    const plan = await planClose(db, c.get('userId') as string);
    return c.json({
      ok: true,
      data: {
        apps: plan.apps.map((a) => ({ id: a.id, name: a.name })),
        reports: plan.reports,
        teams_deleted: plan.deleteTeams.length,
        teams_left: plan.leaveTeams.filter((t) => t.member).map((t) => ({ name: t.name, members_staying: t.others })),
        teams_losing: plan.losses.map((l) => ({ name: l.team, lines: l.lines })),
        blockers: plan.blockers,
        // For the dialog: invoices are the hosted service's, and a server without a sender mails nobody.
        hosted: instanceMode() === 'hosted',
        sends_email: emailProviderConfigured(),
      },
    });
  } catch (err) {
    return dbError(c as never, { message: String(err) });
  }
}

/** No app: the account and its apps. With ?app=: that app's reports and comments, `next` is the next ?after=. */
async function exportData(c: Context): Promise<Response> {
  const db = getServiceClient();
  const userId = c.get('userId') as string;
  try {
    const plan = await planClose(db, userId);
    const appId = c.req.query('app');
    if (!appId) {
      const { data, error } = await db.auth.admin.getUserById(userId);
      if (error) throw new Error(error.message);
      const [devices, settings, mails] = await Promise.all([
        rows(db.from('user_push_subscriptions').select('user_agent, created_at').eq('user_id', userId)),
        rows(db.from('user_notice_settings').select('serious, ready, stuck, critical_at_night, time_zone, quiet_from, quiet_to, last_sent_at, told').eq('user_id', userId)),
        rows(db.from('needs_you_mails').select('waiting, told, last_mail_at').eq('user_id', userId)),
      ]);
      return c.json({ ok: true, data: { account: { id: userId, email: data.user?.email ?? null, created_at: data.user?.created_at ?? null }, notices: { devices, settings: settings[0] ?? null, mails: mails[0] ?? null }, apps: plan.apps.map((a) => ({ id: a.id, name: a.name, slug: a.slug })) } });
    }
    if (!plan.apps.some((a) => a.id === appId)) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'App not found' } }, 404);
    const after = c.req.query('after') || '00000000-0000-0000-0000-000000000000';
    const reports = await rows<Row & { id: string; screenshot_path: string | null }>(db.from('reports').select('*').eq('project_id', appId).gt('id', after).order('id', { ascending: true }).limit(EXPORT_PAGE));
    const ids = reports.map((r) => r.id);
    const comments = ids.length ? await rows(db.from('report_comments').select('*').in('report_id', ids)) : [];
    const screenshots = await signScreenshotLinks(db, appId, reports.filter((r) => r.screenshot_path).map((r) => ({ report_id: r.id, path: r.screenshot_path as string })));
    return c.json({ ok: true, data: { reports, comments, screenshots, next: reports.length === EXPORT_PAGE ? ids[ids.length - 1] : null } });
  } catch (err) {
    return dbError(c as never, { message: String(err) });
  }
}

export function registerAccountCloseRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/me/close', jwtAuth, previewClose);
  app.get('/v1/admin/me/export', jwtAuth, exportData);
  app.post('/v1/admin/me/close', jwtAuth, closeAccount);
}
