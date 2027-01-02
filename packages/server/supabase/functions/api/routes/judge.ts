import type { Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { dbError, callerProjectIds, resolveOwnedProject } from '../shared.ts';
import { JUDGE_ELIGIBLE_STATUSES, judgeEmptyResult, judgeWeekLabel, onlyJudgeable } from '../../_shared/judge-eligibility.ts';
import { graderPatch, readSubstantiveDisagreements, reviewedAfterGrade, SUBSTANTIVE_DISAGREEMENT_DAYS } from '../../_shared/judge-review.ts';
import { isClassifierCategory } from '../../_shared/report-category.ts';
import { personAgreement, storedBreakdownAgreed, type CorrectedReportRow } from '../../_shared/judge-breakdown.ts';
import { latestGradePerReport } from '../../_shared/judge-agreement.ts';
import { reportTitle } from '../../_shared/report-display-title.ts';
import { readRows } from '../../_shared/paged-read.ts';

/** A valid ISO instant from a query value, or null (never a raw filter string). */
function isoOrNull(raw: string | undefined): string | null {
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Weeks of agreement history the stats return (the console's trend line). */
const AGREEMENT_WEEKS = 12;
/** "Recent" on /judge means this many days, and the sentence says so. */
const RECENT_DAYS = 14;
/** Rows read for the trend; a project grading more than this in 12 weeks gets its newest rows only. */
const AGREEMENT_ROW_CAP = 5000;
/** PostgREST answers at most 1,000 rows a request, so the trend is read in pages of this size. */
const AGREEMENT_PAGE = 1000;

type AgreementRow = {
  created_at: string;
  classification_agreed: boolean | null;
  report_id?: string | null;
  /** ADR 0131: the judge's breakdown grade (suggested_correction->breakdown->agreed); null when none. */
  eb_agreed?: unknown;
};
/** Recent disagreements checked for a person's review; a busier project counts its newest only. */
const REVIEW_CHECK_CAP = 300;
/** Report ids per read when checking reviews. */
const REVIEW_ID_CHUNK = 100;

/**
 * The (created_at, classification_agreed) rows since `since`, newest first, in
 * pages up to AGREEMENT_ROW_CAP. Null when a page fails, so the page shows no
 * trend instead of a partial one.
 */
async function readAgreementRows(db: ReturnType<typeof getServiceClient>, pid: string, since: string): Promise<AgreementRow[] | null> {
  const rows: AgreementRow[] = [];
  for (let from = 0; from < AGREEMENT_ROW_CAP; from += AGREEMENT_PAGE) {
    const { data, error } = await db
      .from('classification_evaluations')
      .select('created_at, classification_agreed, report_id, eb_agreed:suggested_correction->breakdown->agreed')
      .eq('project_id', pid)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .range(from, Math.min(from + AGREEMENT_PAGE, AGREEMENT_ROW_CAP) - 1);
    if (error) return null;
    const page = (data ?? []) as AgreementRow[];
    rows.push(...page);
    if (page.length < AGREEMENT_PAGE) break;
  }
  return rows;
}

/** Reports read for the agreement with people; a busier project counts its newest corrections only. */
const PERSON_ROW_CAP = 1000;

/**
 * Reports a person relabelled (experience source `person`) and changed since `since`: a superset,
 * personAgreement keeps those whose correction falls in the window. Null when the read fails.
 */
async function readPersonCorrections(db: ReturnType<typeof getServiceClient>, pid: string, since: string): Promise<CorrectedReportRow[] | null> {
  const { data, error } = await db
    .from('reports')
    .select('lane, signal_promoted_at, source, signal_kind, relabels:experience->relabels')
    .eq('project_id', pid)
    .eq('experience->>source', 'person')
    .gte('updated_at', since)
    .order('updated_at', { ascending: false })
    .limit(PERSON_ROW_CAP);
  return error ? null : ((data ?? []) as CorrectedReportRow[]);
}

/** Monday 00:00 UTC of the week holding `ms` (the same week date_trunc('week') uses). */
function weekStartUtc(ms: number): string {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/**
 * Agreement per week (oldest first) and over the last RECENT_DAYS, from
 * (created_at, classification_agreed) rows. Every number counts reports, not
 * grade rows: the recent window counts each report by its latest grade, and
 * each week by its latest grade that week. `capped` is true when the read hit AGREEMENT_ROW_CAP, so the oldest weeks
 * may be partial.
 */
function agreementSummary(rows: AgreementRow[], now: number) {
  const weeks = new Map<string, { weekStart: string; graded: number; agreed: number }>();
  const recentFrom = now - RECENT_DAYS * 86_400_000;
  let recentGraded = 0;
  let recentDisagreed = 0;
  // How it broke (ADR 0131): only grades that graded a breakdown count, so older rows never dilute it.
  let recentBreakdownGraded = 0;
  let recentBreakdownAgreed = 0;
  const recentDisagreementRows: Array<{ reportId: string; gradedAt: string }> = [];
  // Each week counts each report once, by its latest grade that week (the same rule as below).
  const byWeek = new Map<string, AgreementRow[]>();
  for (const r of rows) {
    const t = Date.parse(r.created_at);
    if (!Number.isFinite(t)) continue;
    const key = weekStartUtc(t);
    const list = byWeek.get(key) ?? [];
    list.push(r);
    byWeek.set(key, list);
  }
  for (const [key, list] of byWeek) {
    const counted = latestGradePerReport(list);
    weeks.set(key, { weekStart: key, graded: counted.length, agreed: counted.filter((r) => r.classification_agreed !== false).length });
  }
  // The recent window counts each report once, by its latest grade (judge-agreement.ts): a
  // re-grade adds a row, and counting both said one report twice. Promise health's N7 and Home's
  // Needs you row use the same rule, so the three numbers agree.
  const recent = latestGradePerReport(rows.filter((r) => {
    const t = Date.parse(r.created_at);
    return Number.isFinite(t) && t >= recentFrom;
  }));
  for (const r of recent) {
    recentGraded += 1;
    const eb = storedBreakdownAgreed(r.eb_agreed);
    if (eb !== null) {
      recentBreakdownGraded += 1;
      if (eb) recentBreakdownAgreed += 1;
    }
    if (r.classification_agreed === false) {
      recentDisagreed += 1;
      if (r.report_id) recentDisagreementRows.push({ reportId: r.report_id, gradedAt: r.created_at });
    }
  }
  return {
    agreementWeeks: [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    recentEvaluations: recentGraded,
    recentDisagreements: recentDisagreed,
    recentDisagreementRows,
    recentBreakdownGraded,
    recentBreakdownAgreed,
    capped: rows.length >= AGREEMENT_ROW_CAP,
  };
}

export function registerJudgeRoutes(app: Hono<{ Variables: Variables }>): void {
  // GET /v1/admin/judge/stats — posture banner + JUDGE SNAPSHOT.
  app.get('/v1/admin/judge/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      totalEvaluations: 0,
      latestWeekScore: null as number | null,
      latestWeekLabel: null as string | null,
      latestWeekEvalCount: 0,
      weekOverWeekDriftPct: null as number | null,
      disagreementCount: 0,
      disagreementRatePct: null as number | null,
      /** Days that "recent" covers in the fields below. */
      recentWindowDays: RECENT_DAYS,
      /** Grades in the last recentWindowDays; null when that read failed. */
      recentEvaluations: null as number | null,
      recentDisagreements: null as number | null,
      /** Recent disagreements a person has not reviewed yet; null when that read failed. */
      recentToReview: null as number | null,
      /** Recent disagreements that needed a person, and how many of those were reviewed after their grade; null when that read failed. */
      recentNeedingReview: null as number | null,
      recentReviewed: null as number | null,
      /** Recent grades that graded how the experience broke (ADR 0131), and how many agreed; null when the read failed. */
      recentBreakdownGraded: null as number | null,
      recentBreakdownAgreed: null as number | null,
      /** Stage 2's breakdown against people's corrections over 12 weeks (judge-breakdown.ts personAgreement); null when the read failed. */
      personBreakdown: null as { corrected: number; sameCode: number; sameFamily: number; windowDays: number; capped: boolean } | null,
      /** Share of grades per week where the grader agreed with the diagnosis, oldest first. */
      agreementWeeks: [] as Array<{ weekStart: string; graded: number; agreed: number }>,
      agreementCapped: false,
      classifiedReports: 0,
      ungradedReports: 0,
      promptVersionCount: 0,
      activePromptCount: 0,
      lastEvalAt: null as string | null,
      staleHours: null as number | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'no_evals'
        | 'low_score'
        | 'drifting'
        | 'disagreements'
        | 'stale'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const activeProject = resolvedProject.project;
    const pid = activeProject.id;

    const agreementSince = new Date(Date.now() - AGREEMENT_WEEKS * 7 * 86_400_000).toISOString();
    const substantiveSince = new Date(Date.now() - SUBSTANTIVE_DISAGREEMENT_DAYS * 86_400_000).toISOString();
    // ?counts=1: the sidebar's one number (nav-meta include=sidebar), the same count as below without
    // the page's other reads (MB-089). A failed read falls through to the full answer and its fallback.
    if (c.req.query('counts') === '1') {
      const substantive = await readSubstantiveDisagreements(db, [pid], substantiveSince);
      if (substantive) return c.json({ ok: true, data: { disagreementCount: substantive.length } });
    }
    const [weekRes, evalCountRes, disagreeRes, lastEvalRes, classifiedRes, promptCountRes, activePromptRes, ungradedRes, agreementRes, substantiveRes, personRes] =
      await Promise.all([
        db.rpc('weekly_judge_scores', { p_project_id: pid, p_weeks: 2 }),
        db
          .from('classification_evaluations')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', pid),
        db
          .from('classification_evaluations')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', pid)
          .eq('classification_agreed', false),
        db
          .from('classification_evaluations')
          .select('created_at')
          .eq('project_id', pid)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        db
          .from('reports')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', pid)
          .in('status', ['classified', 'triaged', 'grouped', 'dispatched']),
        // Counts only: the old read pulled up to 200 prompt rows to count them.
        db
          .from('prompt_versions')
          .select('id', { count: 'exact', head: true })
          .or(`project_id.is.null,project_id.eq.${pid}`),
        db
          .from('prompt_versions')
          .select('id', { count: 'exact', head: true })
          .or(`project_id.is.null,project_id.eq.${pid}`)
          .eq('is_active', true),
        // Exactly what judge-batch would pick up — the stale nudge only makes
        // sense while this is > 0, otherwise a re-run grades nothing.
        onlyJudgeable(
          db
            .from('reports')
            .select('id', { count: 'exact', head: true })
            .eq('project_id', pid)
            .in('status', [...JUDGE_ELIGIBLE_STATUSES])
            .is('judge_evaluated_at', null),
        ),
        // Two narrow columns over 12 weeks, read in pages: the agreement
        // trend and the recent window, so "recent" is really recent (64c2b3df).
        readAgreementRows(db, pid, agreementSince),
        // What the badge, the Checks card and "Review N" count: a wrong category, an overconfident
        // diagnosis or noise in the last 14 days (a severity move of 2+ ranks too). Nits stay in the grade.
        readSubstantiveDisagreements(db, [pid], substantiveSince),
        // ADR 0133: reports a person relabelled, to check stage 2's breakdown against people.
        readPersonCorrections(db, pid, agreementSince),
      ]);
    const agreement = agreementRes === null ? null : agreementSummary(agreementRes, Date.now());
    // Recent disagreements nobody has reviewed yet (Accept / Keep on /judge set the category):
    // the page's "Review N". Null when the read fails, so the page falls back to the plain count.
    let recentToReview: number | null = null;
    // Review r4 (2026-12-10, lead, on the owner's delegation): how many needed a person and how many
    // of those were reviewed after their grade, so the page can tell "none needed review" from
    // "all were reviewed". A 0 to review alone said "You reviewed them all" when nothing needed it.
    // Null together with recentToReview. Rows past REVIEW_CHECK_CAP count as not reviewed.
    let recentNeedingReview: number | null = null;
    let recentReviewed: number | null = null;
    // Review r4 P1-7 (2026-12-15): one rule for "needs your review". The page said "None of them need
    // your review" while it listed the same disagreements under Worst disagreements and the report
    // said "Review disagrees: check the triage". Every disagreement in the window now waits for a
    // verified review; the substantive ones still drive the badge and Checks below.
    // One row per report, by its latest grade: a re-graded report is one disagreement.
    const latestPerReport = (rows: ReadonlyArray<{ reportId: string; gradedAt: string }>) => {
      const by = new Map<string, { reportId: string; gradedAt: string }>();
      for (const r of rows) if (!by.has(r.reportId) || r.gradedAt > by.get(r.reportId)!.gradedAt) by.set(r.reportId, r);
      return [...by.values()];
    };
    const toReviewRows = agreement?.recentDisagreementRows
      ? latestPerReport(agreement.recentDisagreementRows)
      : (substantiveRes ? substantiveRes.filter((r): r is { reportId: string; gradedAt: string } => Boolean(r.reportId)) : null);
    if (toReviewRows) {
      const pending = toReviewRows.slice(0, REVIEW_CHECK_CAP);
      if (pending.length === 0) {
        recentToReview = 0;
        recentNeedingReview = 0;
        recentReviewed = 0;
      } else {
        // Ids in chunks of 100: 300 UUIDs in one `.in()` is an ~11 KB URL some gateways refuse.
        const ids = [...new Set(pending.map((p) => p.reportId))];
        const chunks: string[][] = [];
        for (let i = 0; i < ids.length; i += REVIEW_ID_CHUNK) chunks.push(ids.slice(i, i + REVIEW_ID_CHUNK));
        const reads = await Promise.all(
          chunks.map((chunk) => db.from('reports').select('id, category_confirmed_at, category_confirmed_evidence').in('id', chunk)),
        );
        if (reads.every((r) => !r.error)) {
          const confirmed = reads.flatMap((r) => (r.data ?? []) as Array<{ id: string; category_confirmed_at: string | null; category_confirmed_evidence: string | null }>);
          const at = new Map(confirmed.map((r) => [r.id, r]));
          // R4-2: only a verified Accept / Keep reviews a disagreement.
          const open = pending.filter((p) => !reviewedAfterGrade(at.get(p.reportId)?.category_confirmed_at, p.gradedAt, at.get(p.reportId)?.category_confirmed_evidence)).length;
          recentToReview = open + Math.max(0, toReviewRows.length - pending.length);
          recentNeedingReview = toReviewRows.length;
          recentReviewed = pending.length - open;
        }
      }
    }

    const weeks = (weekRes.data ?? []) as Array<{
      week_start: string;
      avg_score: number;
      eval_count: number;
    }>;
    weeks.sort((a, b) => (a.week_start < b.week_start ? 1 : -1));
    const latest = weeks[0];
    const previous = weeks[1];

    const totalEvaluations = evalCountRes.count ?? 0;
    // All-time disagreements of any reason: only the all-time share below reads them.
    const allDisagreements = disagreeRes.count ?? 0;
    // The badge and Checks: substantive ones in 14 days (the all-time count when that read failed).
    const disagreementCount = substantiveRes ? substantiveRes.length : allDisagreements;
    const classifiedReports = classifiedRes.count ?? 0;
    const ungradedReports = ungradedRes.count ?? 0;
    const promptVersionCount = promptCountRes.count ?? 0;
    const activePromptCount = activePromptRes.count ?? 0;

    const latestWeekScore = latest?.avg_score != null ? Number(latest.avg_score) : null;
    const latestWeekEvalCount = latest?.eval_count ?? 0;
    const latestWeekLabel = latest?.week_start ? judgeWeekLabel(latest.week_start) : null;

    let weekOverWeekDriftPct: number | null = null;
    if (latest && previous && previous.avg_score > 0) {
      weekOverWeekDriftPct = Math.round(
        ((previous.avg_score - latest.avg_score) / previous.avg_score) * 100,
      );
    }

    const disagreementRatePct =
      totalEvaluations > 0
        ? Math.round((allDisagreements / totalEvaluations) * 100)
        : null;

    const lastEvalAt = lastEvalRes.data?.created_at ?? null;
    let staleHours: number | null = null;
    if (lastEvalAt) {
      staleHours = Math.floor(
        (Date.now() - new Date(lastEvalAt).getTime()) / (1000 * 60 * 60),
      );
    }

    let topPriority: typeof empty.topPriority = 'healthy';
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;
    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`;

    if (totalEvaluations === 0) {
      topPriority = 'no_evals';
      topPriorityLabel =
        ungradedReports > 0
          ? `No judge scores yet — ${ungradedReports} classified report${ungradedReports === 1 ? '' : 's'} ready to grade.`
          : 'Classify a few bugs in Reports first — then run the judge.';
      topPriorityTo = ungradedReports > 0 ? scoped('/judge?action=run') : scoped('/reports?tab=queue');
    } else if (latestWeekScore != null && latestWeekScore < 0.6) {
      topPriority = 'low_score';
      topPriorityLabel = `Classifier scores are ${Math.round(latestWeekScore * 100)}% — triage quality may be wrong. Review the lowest-scored evaluations, then tune the prompt in Prompt Lab.`;
      // The banner button reads "Review evaluations" (console QA #248).
      topPriorityTo = scoped('/judge?tab=evaluations&sort=score_asc');
    } else if (weekOverWeekDriftPct != null && weekOverWeekDriftPct >= 5) {
      topPriority = 'drifting';
      topPriorityLabel = `Scores dropped ${weekOverWeekDriftPct}% week-over-week — review mismatches before merging fixes.`;
      topPriorityTo = scoped('/judge?tab=evaluations&filter=disagreement');
    } else if (
      agreement && agreement.recentEvaluations >= 5
        ? ((substantiveRes ? substantiveRes.length : agreement.recentDisagreements) / agreement.recentEvaluations) * 100 >= 20
        : disagreementRatePct != null && disagreementRatePct >= 20
    ) {
      topPriority = 'disagreements';
      // Say which window the share covers: the old label said "recent" over
      // an all-time count (64c2b3df).
      topPriorityLabel =
        agreement && agreement.recentEvaluations >= 5
          ? substantiveRes
            ? `The grader found a wrong category, an overconfident diagnosis or noise on ${Math.round((substantiveRes.length / agreement.recentEvaluations) * 100)}% of the ${agreement.recentEvaluations} grades in the last ${RECENT_DAYS} days. Review them before merging their fixes.`
            : `The grader disagreed with the diagnosis on ${Math.round((agreement.recentDisagreements / agreement.recentEvaluations) * 100)}% of the ${agreement.recentEvaluations} grades in the last ${RECENT_DAYS} days. Review them before merging their fixes.`
          : `The grader disagreed with the diagnosis on ${disagreementRatePct}% of all ${totalEvaluations} grades so far. Review them before merging their fixes.`;
      topPriorityTo = scoped('/judge?tab=evaluations&filter=disagreement');
    } else if (staleHours != null && staleHours > 72 && ungradedReports > 0) {
      topPriority = 'stale';
      topPriorityLabel = `Last judge run was ${staleHours}h ago and ${ungradedReports} report${ungradedReports === 1 ? ' is' : 's are'} waiting — run again so you know triage quality still holds.`;
      topPriorityTo = scoped('/judge?action=run');
    } else {
      topPriority = 'healthy';
      topPriorityLabel =
        latestWeekScore != null
          ? `${Math.round(latestWeekScore * 100)}% ${latestWeekLabel ?? 'this week'} · ${latestWeekEvalCount} evals`
          : `${totalEvaluations} total evaluations`;
      topPriorityTo = scoped('/judge?tab=trend');
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        totalEvaluations,
        latestWeekScore,
        latestWeekLabel,
        latestWeekEvalCount,
        weekOverWeekDriftPct,
        disagreementCount,
        disagreementRatePct,
        recentWindowDays: RECENT_DAYS,
        recentEvaluations: agreement?.recentEvaluations ?? null,
        recentDisagreements: agreement?.recentDisagreements ?? null,
        recentToReview,
        recentNeedingReview,
        recentReviewed,
        recentBreakdownGraded: agreement?.recentBreakdownGraded ?? null,
        recentBreakdownAgreed: agreement?.recentBreakdownAgreed ?? null,
        personBreakdown: personRes
          ? { ...personAgreement(personRes, Date.parse(agreementSince)), windowDays: AGREEMENT_WEEKS * 7, capped: personRes.length >= PERSON_ROW_CAP }
          : null,
        agreementWeeks: agreement?.agreementWeeks ?? [],
        agreementCapped: agreement?.capped ?? false,
        classifiedReports,
        ungradedReports,
        promptVersionCount,
        activePromptCount,
        lastEvalAt,
        staleHours,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  // Judge scores / drift data
  app.get('/v1/admin/judge-scores', jwtAuth, async (c) => {
    // Aggregates across all owned projects so multi-project accounts see the
    // full picture, not the first project only. We call weekly_judge_scores
    // per project then bucket-merge in JS — RPC isn't variadic over project_ids.
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { weeks: [] } });

    const perProject = await Promise.all(
      projectIds.map((pid) => db.rpc('weekly_judge_scores', { p_project_id: pid, p_weeks: 12 })),
    );
    const buckets = new Map<
      string,
      {
        week_start: string;
        sum_score: number;
        sum_acc: number;
        sum_sev: number;
        sum_comp: number;
        sum_repro: number;
        eval_count: number;
      }
    >();
    for (const r of perProject) {
      for (const w of r.data ?? []) {
        const key = String(w.week_start);
        const prev = buckets.get(key) ?? {
          week_start: key,
          sum_score: 0,
          sum_acc: 0,
          sum_sev: 0,
          sum_comp: 0,
          sum_repro: 0,
          eval_count: 0,
        };
        const n = Number(w.eval_count ?? 0);
        prev.sum_score += Number(w.avg_score ?? 0) * n;
        prev.sum_acc += Number(w.avg_accuracy ?? 0) * n;
        prev.sum_sev += Number(w.avg_severity ?? 0) * n;
        prev.sum_comp += Number(w.avg_component ?? 0) * n;
        prev.sum_repro += Number(w.avg_repro ?? 0) * n;
        prev.eval_count += n;
        buckets.set(key, prev);
      }
    }
    const weeks = [...buckets.values()]
      .sort((a, b) => (a.week_start < b.week_start ? 1 : -1))
      .map((b) => ({
        week_start: b.week_start,
        avg_score: b.eval_count ? b.sum_score / b.eval_count : 0,
        avg_accuracy: b.eval_count ? b.sum_acc / b.eval_count : 0,
        avg_severity: b.eval_count ? b.sum_sev / b.eval_count : 0,
        avg_component: b.eval_count ? b.sum_comp / b.eval_count : 0,
        avg_repro: b.eval_count ? b.sum_repro / b.eval_count : 0,
        eval_count: b.eval_count,
      }));
    return c.json({ ok: true, data: { weeks } });
  });

  // Per-report judge evaluations — paginated table for the Judge page.
  app.get('/v1/admin/judge/evaluations', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { evaluations: [] } });

    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50), 1), 200);
    const page = Math.max(Math.floor(Number(c.req.query('page') ?? 1)) || 1, 1);
    const sort =
      c.req.query('sort') === 'score_asc'
        ? { col: 'judge_score', asc: true }
        : { col: 'created_at', asc: false };
    // Optional filter so the JudgePage leaderboard rows can drill into a
    // specific prompt version's evaluations. PageHelp
    // previously promised "click a row to see the evaluations that drove it"
    // but rows were inert. Filter is a string match on the stored prompt
    // version label (e.g. "v3-active", "v4-cand").
    const promptVersion = c.req.query('prompt_version')?.trim() || null;
    // The leaderboard ranks a (stage, version) pair: judge-batch credits a
    // report's score to its stage1 AND stage2 prompt versions. So a stage
    // drill-down matches reports that ran that version AT that stage, not the
    // single prompt_version string stored on the evaluation (console QA #247).
    const promptStage = c.req.query('prompt_stage')?.trim() || null;
    // Disagreements are filtered here, over every evaluation, so the list
    // agrees with the "N disagree" badge instead of the latest 50 (QA #247).
    const disagreementOnly = c.req.query('disagreement') === '1';
    // Trend brush range (QA #107): ISO instants, validated.
    const fromIso = isoOrNull(c.req.query('from'));
    const toIso = isoOrNull(c.req.query('to'));

    // Stage drill-down: an inner join on the report's own stage version, so
    // the filter covers every matching evaluation in one query.
    const stageColumn =
      promptVersion && promptStage === 'stage1'
        ? 'stage1_prompt_version'
        : promptVersion && promptStage === 'stage2'
          ? 'stage2_prompt_version'
          : null;

    const evalColumns =
      'id, report_id, project_id, judge_model, judge_score, accuracy_score, severity_score, component_score, repro_score, classification_agreed, judge_reasoning, prompt_version, created_at, judge_fallback_used, suggested_correction';
    let q = db
      .from('classification_evaluations')
      .select(stageColumn ? `${evalColumns}, reports!inner(${stageColumn})` : evalColumns, { count: 'exact' })
      .in('project_id', projectIds);
    if (stageColumn) q = q.eq(`reports.${stageColumn}`, promptVersion);
    else if (promptVersion) q = q.eq('prompt_version', promptVersion);
    if (disagreementOnly) q = q.eq('classification_agreed', false);
    if (fromIso) q = q.gte('created_at', fromIso);
    if (toIso) q = q.lte('created_at', toIso);
    const { data, error, count } = await q
      .order(sort.col, { ascending: sort.asc })
      .range((page - 1) * limit, page * limit - 1);
    if (error) return dbError(c, error);
    // The select string is computed (stage join), so the typed parser cannot
    // read it: name the row shape here.
    const evalRows = (data ?? []) as unknown as Array<Record<string, unknown> & { reports?: unknown }>;

    // Hydrate each row with the underlying report's human summary so the
    // Judge table can display "Submit button on /checkout has wrong size"
    // instead of "f9b3c2…" — the original UX audit called the hash-only
    // column literally unreadable for triage decisions.
    const reportIds = Array.from(
      new Set(evalRows.map((r) => r.report_id as string).filter(Boolean)),
    );
    const summaryMap = new Map<
      string,
      {
        title: string | null;
        severity: string | null;
        status: string | null;
        category: string | null;
        component: string | null;
        categoryConfirmedAt: string | null;
        categoryConfirmedEvidence: string | null;
      }
    >();
    if (reportIds.length > 0) {
      const { data: reportRows } = await db
        .from('reports')
        .select('id, title, summary, description, severity, status, category, component, category_confirmed_at, category_confirmed_evidence')
        .in('id', reportIds);
      for (const r of (reportRows ?? []) as Array<Record<string, unknown>>) {
        const str = (v: unknown) => (typeof v === 'string' ? v : null);
        summaryMap.set(r.id as string, {
          title: reportTitle({ title: str(r.title), summary: str(r.summary), description: str(r.description) }),
          severity: str(r.severity),
          status: str(r.status),
          category: str(r.category),
          component: str(r.component),
          categoryConfirmedAt: str(r.category_confirmed_at),
          categoryConfirmedEvidence: str(r.category_confirmed_evidence),
        });
      }
    }
    const enriched = evalRows.map((joined) => {
      // Drop the join column; the row keeps its own fields only.
      // The raw suggestion stays server-side: the console gets only the PATCH body it can send.
      const { reports: _join, suggested_correction: suggested, ...row } = joined;
      const meta = summaryMap.get(row.report_id as string);
      const now = { category: meta?.category ?? null, severity: meta?.severity ?? null, component: meta?.component ?? null };
      return {
        ...row,
        report_summary: meta?.title ?? null,
        report_severity: meta?.severity ?? null,
        report_status: meta?.status ?? null,
        // The review step (Accept grader's view / Keep diagnosis), _shared/judge-review.ts.
        // Only a category PATCH accepts back: a reporter's own (feature, question…) can't be
        // re-confirmed, so the console offers no Keep for it instead of a 400.
        report_category: isClassifierCategory(now.category) ? now.category : null,
        report_component: now.component,
        grader_patch: row.classification_agreed === false && meta ? graderPatch(suggested, now) : null,
        reviewed: meta ? reviewedAfterGrade(meta.categoryConfirmedAt, row.created_at as string, meta.categoryConfirmedEvidence) : false,
        // R4-2: someone set the category after the grade without the console's proof: shown, never counted.
        reviewed_unverified: meta ? !reviewedAfterGrade(meta.categoryConfirmedAt, row.created_at as string, meta.categoryConfirmedEvidence) && reviewedAfterGrade(meta.categoryConfirmedAt, row.created_at as string, 'person_verified') : false,
      };
    });
    return c.json({ ok: true, data: { evaluations: enriched, total: count ?? enriched.length, page, limit } });
  });

  // Score distribution histogram (bucketed into 10 deciles).
  app.get('/v1/admin/judge/distribution', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0)
      return c.json({ ok: true, data: { buckets: Array(10).fill(0), total: 0 } });

    const { data, error } = await readRows('classification_evaluations', (count) => db
      .from('classification_evaluations')
      .select('judge_score', { count })
      .in('project_id', projectIds)
      .not('judge_score', 'is', null));
    if (error) return dbError(c, error);
    const buckets = Array(10).fill(0) as number[];
    for (const row of data ?? []) {
      const s = Math.max(0, Math.min(0.9999, Number(row.judge_score ?? 0)));
      const bin = Math.floor(s * 10);
      buckets[bin] = (buckets[bin] ?? 0) + 1;
    }
    return c.json({ ok: true, data: { buckets, total: (data ?? []).length } });
  });

  // Trigger judge-batch on demand for the user's projects (fire-and-forget).
  app.post('/v1/admin/judge/run', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: false, error: { code: 'NO_PROJECT', message: 'No project found' } }, 404);
    }
    // Pre-flight with judge-batch's own eligibility rule. judge-batch is
    // fire-and-forget, so its answer never reaches the caller: without this a
    // project with nothing ungraded got "dispatched" and a silent 0-eval run.
    const { data: settingsRows, error: settingsErr } = await db
      .from('project_settings')
      .select('project_id, judge_enabled')
      .in('project_id', projectIds);
    if (settingsErr) return dbError(c, settingsErr);
    const enabledIds = (settingsRows ?? [])
      .filter((s) => s.judge_enabled)
      .map((s) => s.project_id as string);

    const runnable: string[] = [];
    let eligibleReports = 0;
    for (const pid of enabledIds) {
      const { count, error: countErr } = await onlyJudgeable(
        db
          .from('reports')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', pid)
          .in('status', [...JUDGE_ELIGIBLE_STATUSES])
          .is('judge_evaluated_at', null),
      );
      if (countErr) return dbError(c, countErr);
      if ((count ?? 0) > 0) {
        runnable.push(pid);
        eligibleReports += count ?? 0;
      }
    }

    const empty = judgeEmptyResult({
      projectsChecked: projectIds.length,
      judgeEnabledProjects: enabledIds.length,
      eligibleReports,
    });
    if (empty) {
      return c.json({ ok: true, data: { dispatched: 0, ...empty } });
    }

    // Fire-and-forget per project; we don't await — the page polls or uses
    // realtime to pick up new evaluations.
    const url = `${Deno.env.get('SUPABASE_URL')}/functions/v1/judge-batch`;
    const headers = {
      Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
      'Content-Type': 'application/json',
    };
    for (const pid of runnable) {
      fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: pid, trigger: 'manual' }),
      }).catch(() => {
        /* best-effort */
      });
    }
    return c.json({ ok: true, data: { dispatched: runnable.length, eligible: eligibleReports } });
  });

  // Prompt-version leaderboard — joins prompt_versions with eval counts.
  app.get('/v1/admin/judge/prompts', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) return c.json({ ok: true, data: { prompts: [] } });

    const { data } = await db
      .from('prompt_versions')
      .select(
        'id, project_id, stage, version, is_active, is_candidate, traffic_percentage, avg_judge_score, total_evaluations, created_at',
      )
      .or(`project_id.is.null,project_id.in.(${projectIds.join(',')})`)
      .order('avg_judge_score', { ascending: false, nullsFirst: false })
      .order('total_evaluations', { ascending: false })
      .limit(50);
    return c.json({ ok: true, data: { prompts: data ?? [] } });
  });

}
