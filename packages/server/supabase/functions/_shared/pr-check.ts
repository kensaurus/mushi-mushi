/**
 * FILE: packages/server/supabase/functions/_shared/pr-check.ts
 * PURPOSE: "Mushi check" (ADR 0116): the outcome of one pull request head, and
 *          what the GitHub check run says. Pure: no I/O.
 *
 *   Pass         nothing Mushi checked got worse (or no screen changed);
 *   Hold         something got worse: a page's score fell past the hold line
 *                or below the app's floor, a page stopped loading, a design
 *                rule broke, the page got harder to understand, or a
 *                destructive action starts ticked or never asks;
 *   Not checked  a screen change Mushi could not compare (no worker, no serve
 *                command, a capture that failed) or a diff it could not read.
 *                Never a pass (ADR 0102).
 *
 * GitHub (block mode): Pass = success, Hold = failure, Not checked =
 * action_required, so neither merges where "Mushi check" is required. Report
 * only (warn): Hold and Not checked read neutral. An owner's override (one
 * head, with a reason) reads success with who and why.
 */

import { designRulesCheck, isUiPath, noDiffLine, screensCheck, type QualityMode, type QualityPolicy } from './quality-gate.ts'
import { carriesFacts, factChanges, prRuleHits, RULE_GROUP, type PrCheckFile, type PrRuleGroup, type PrRuleHit } from './pr-check-rules.ts'
import { isCiConfigPath } from './pr-check-read.ts'
import { onlyAdvisoryGaps, type PrCheckItem, type PrCheckItemStatus, type PrCheckOutcome } from './pr-check-types.ts'
export type { PrCheckItem, PrCheckItemId, PrCheckItemStatus, PrCheckOutcome } from './pr-check-types.ts'
import type { PairPage } from './screen-pair.ts'
import { blastRadiusItem, type PolicyScan } from './rls-blast-radius.ts'
import { expectationMarkdown, type Expectation } from './expectation-contract.ts'
import { migrationSafetyItem } from './migration-safety.ts'
import { testWeakeningItem } from './test-weakening.ts'
import { guardsItem, type LiveGuard } from './bug-guards.ts'
import { areaWords, type DiffReadNeed, type DiffReadStatus } from './diff-read-gate.ts'
import { isHeldVerdict, type HoldState } from './fold-holds.ts'
import { apiContractItem, type ApiContractState } from './api-contract-item.ts'
import { textOnly } from './outbound-text.ts'

/** The check run's name on GitHub: what a ruleset requires. */
export const PR_CHECK_NAME = 'Mushi check'


/** What Mushi knows about the screens of this head. */
export type PrScreens =
  | { state: 'pair'; pair: readonly PairPage[] }
  /** A worker is capturing base and head now. */
  | { state: 'waiting'; note: string }
  /** No capture will come: the reason (no serve command, no worker, capture failed). */
  | { state: 'none'; why: string }
  /**
   * The app has not set how it is served (release flag setup_gap_off_pr): an app-level setup step,
   * not a finding on this PR. The item is an advisory Not checked that says why and links to the
   * setting (neutral on GitHub, never OK), and it counts in the app's screens coverage (ADR 0116
   * Block promotion, lead 2026-12-06). An incomplete file list keeps it a blocking Not checked.
   */
  | { state: 'setup'; why: string; settingsUrl: string }

/** A fix this pull request folds in ("Mushi report: <id>" lines), with its latest AI review. */
export interface FoldedFix {
  reportId: string
  /** The latest finished AI review of the report's fix; null when it was never reviewed. */
  verdict: 'merge' | 'hold' | 'fix_first' | null
  /**
   * The pull request says how the review's concern was resolved (a "Resolved <id>: …" line). Shown
   * as the batch's explanation; since 2026-12-10 (D22) it no longer clears a hold: `person` does.
   */
  explained: boolean
  /** The member's fix attempt (the one this pull request ships), when known. */
  attemptId?: string
  /**
   * Where a held member stands with a person on its own head (fold-holds.ts holdState): 'cleared'
   * is the only thing that lets a held member through. Absent = no person decided (deny by default).
   */
  person?: HoldState
  /** The console page where a person decides this hold: one click from the check. */
  decideUrl?: string
  /**
   * A held fix PR this pull request does not list but whose every file it changes (fold-holds.ts,
   * #1418 carrying held #1414). Absent for a listed member.
   */
  unlistedPr?: number
  /**
   * Release flag pr_check_fold_quality (S-D, audit-pipeline Critical #1): the quality gate's stored
   * verdict (ADR 0102) on the report's newest checked fix head, and whether an owner approved it.
   * Absent = the flag is off (today's behaviour); null = no quality verdict was stored.
   */
  quality?: { verdict: 'ship' | 'hold' | 'needs_you'; approved: boolean } | null
  /**
   * ADR 0132: whether this member needs a person to read its diff (from its stored expectation
   * contract) and whether one did, on the member's own head. Absent or null = not known.
   */
  diffRead?: { need: DiffReadNeed; status: DiffReadStatus } | null
}

export interface PrCheckInput {
  /** Fixes this pull request folds in; empty for a PR that lists none. */
  folded?: readonly FoldedFix[]
  files: readonly PrCheckFile[]
  /**
   * The head commit's date, when GitHub's compare answer gave it. A date-stamp key moved to within a
   * day of it is a routine bump, not a fact to hold on. Absent, every date change holds.
   */
  headDate?: string | null
  /** False when GitHub had more files than Mushi read. */
  filesComplete: boolean
  screens: PrScreens
  policy: QualityPolicy
  /**
   * Release flag rls_blast_radius (ADR 0122): present only when it is on for
   * the app; then `scan` is its last Security scan's policy list, or null.
   * Absent, the check has no Policies item (today's behaviour).
   */
  /** `scanWithoutRefsAt`: the newest database scan, when it predates policy references (S-r8-5). */
  policyScan?: { scan: PolicyScan | null; scanWithoutRefsAt?: string | null; setupUrl?: string }
  /**
   * Release flag pr_check_migration_safety is on for the app: a Migrations
   * item (migration-safety.ts). Absent or false: no item (today's behaviour).
   */
  migrationSafety?: boolean
  /**
   * Release flag pr_check_test_weakening is on for the app: a Tests item
   * (test-weakening.ts). `agentPr`: a Mushi fix opened this pull request, so
   * a weakened test holds; on anyone else's it is a note. Absent: no item.
   */
  testWeakening?: { agentPr: boolean }
  /**
   * Release flag pr_check_bug_guards is on for the app (ADR 0129): a Bug guards item over the
   * repo's live guards. `agentPr`: an agent or Mushi opened this pull request, so a weakened
   * guard holds; on a person's it is a note naming the guard and its report. Absent: no item.
   */
  guards?: { agentPr: boolean; live: readonly LiveGuard[] }
  /**
   * Release flag pr_check_api_contract is on for the app: an API contract item
   * from the app's spec-drift run for this head (api-contract-item.ts). Absent: no item.
   */
  apiContract?: ApiContractState
  /** Release flag pairwise_screen_hold is on for the app (ADR 0122). */
  pairwise?: boolean
  /**
   * The side-by-side looks did not come within PAIRWISE_WAIT_MS of the capture.
   * If they were the only gap, the screens item is an advisory Not checked
   * ("Screens not compared (timed out)"): neutral on GitHub, never a merge stop.
   */
  pairwiseTimedOut?: boolean
  /**
   * Release flag pr_check_rules_advisory: design rules, destructive actions and easy-to-understand
   * findings, and a CI change that only bumps pinned action versions, are advisory (shown, counted,
   * never a hold) until a new sample shows the rules precise (ADR 0116 Block promotion).
   */
  rulesAdvisory?: boolean
  /** Release flag pr_check_deleted_copy_note: copy in a screen or copy file the change deletes whole is noted, not held (#1411). */
  deletedCopyNote?: boolean
  now?: Date
}

export interface PrCheckResult {
  outcome: PrCheckOutcome
  checks: PrCheckItem[]
  /** Holds first, then what was not checked: one sentence each. */
  reasons: string[]
  uiTouched: boolean
}

const GROUP_WORDS: Record<PrRuleGroup, { name: string; pass: string; none: string }> = {
  comprehension: {
    name: 'Easy to understand',
    pass: 'No sentence said twice, no raw ids outside developer details, one word per status, no box in a box.',
    none: 'No screen code changed.',
  },
  destructive: {
    name: 'Destructive actions',
    pass: 'No new delete or remove control starts ticked or skips a confirm, and no code builds DROP statements.',
    none: 'No screen or server code changed.',
  },
}

function ruleItem(group: PrRuleGroup, hits: readonly PrRuleHit[], touched: boolean, unread: readonly string[], allUnread: readonly string[] = unread): PrCheckItem {
  const w = GROUP_WORDS[group]
  const mine = hits.filter((h) => RULE_GROUP[h.rule] === group)
  if (mine.length > 0) {
    const first = mine[0]!
    return {
      id: group,
      status: 'fail',
      label: `${w.name}: ${mine.length} ${mine.length === 1 ? 'problem' : 'problems'}`,
      detail: `${first.message} (${first.file}:${first.line})${mine.length > 1 ? ` And ${mine.length - 1} more.` : ''}`,
      hits: mine.slice(0, 40),
    }
  }
  if (!touched) return { id: group, status: 'not_needed', label: `${w.name}: nothing to check`, detail: w.none }
  if (group === 'comprehension' && unread.length > 0) {
    return { id: group, status: 'not_checked', label: `${w.name}: not all read`, detail: noDiffLine(allUnread) }
  }
  return { id: group, status: 'pass', label: `${w.name}: kept`, detail: w.pass }
}

/** CI and workflow files always wait for a person, whoever opened the PR (ADR 0116). */
function ciConfigItem(files: readonly PrCheckFile[], rulesAdvisory = false): PrCheckItem {
  const ci = files.map((f) => f.filename).filter(isCiConfigPath)
  if (ci.length === 0) return { id: 'ci_config', status: 'not_needed', label: 'CI and workflows: not changed', detail: 'No CI or workflow file changed.' }
  if (rulesAdvisory && onlyPinnedActionBumps(files)) {
    return {
      id: 'ci_config',
      status: 'fail',
      advisory: true,
      label: `CI and workflows: pinned action ${ci.length === 1 ? 'version' : 'versions'} bumped`,
      detail: `It only moves pinned action versions in ${ci.slice(0, 3).join(', ')}${ci.length > 3 ? ` and ${ci.length - 3} more` : ''}, the same actions at a new commit. Shown, not held.`,
      evidence: { pinnedBumpOnly: true },
    }
  }
  return {
    id: 'ci_config',
    status: 'fail',
    label: `CI and workflows: ${ci.length} ${ci.length === 1 ? 'file' : 'files'} changed`,
    detail: `It changes ${ci.slice(0, 3).join(', ')}${ci.length > 3 ? ` and ${ci.length - 3} more` : ''}: CI and workflow changes always wait for a person, whoever opened the pull request.`,
  }
}

/** The items whose findings are advisory under release flag pr_check_rules_advisory. */
const ADVISORY_RULE_ITEMS = new Set(['design_rules', 'destructive', 'comprehension'])
const ADVISORY_RULE_NOTE = 'Advisory: shown and counted, never a hold, while this rule is measured (it held wrongly too often).'

/** `uses: owner/action@<40-hex sha>` (an optional `# v1.2.3` after it). */
const PINNED_USES = /^\s*-?\s*uses:\s*([\w.-]+\/[\w./-]+)@([0-9a-f]{40})\s*(?:#.*)?$/

/**
 * Pure: every changed file is CI config and only moves pinned action SHAs (`uses: x@<sha> # v1` to
 * `@<sha2> # v2`, the same actions), nothing else. A Dependabot action bump: shown, never a hold
 * (lead 2026-12-06).
 */
export function onlyPinnedActionBumps(files: readonly PrCheckFile[]): boolean {
  if (files.length === 0 || !files.every((f) => isCiConfigPath(f.filename))) return false
  for (const f of files) {
    if (!f.patch) return false
    const removed: string[] = []
    const added: string[] = []
    for (const raw of f.patch.split('\n')) {
      if (raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('@@') || raw.startsWith('\\')) continue
      if (raw.startsWith('-')) removed.push(raw.slice(1))
      else if (raw.startsWith('+')) added.push(raw.slice(1))
    }
    if (removed.length === 0 || removed.length !== added.length) return false
    const actions = (lines: string[]) => lines.map((l) => PINNED_USES.exec(l)?.[1] ?? null)
    const before = actions(removed)
    const after = actions(added)
    if (before.some((a) => a === null) || after.some((a) => a === null)) return false
    if ([...before].sort().join('\n') !== [...after].sort().join('\n')) return false
    // A new major version (`# v4.8.0` to `# v6.3.0`) can change what the action does: a person looks
    // (mushi-mushi #1350, setup-java). A version comment missing on either side is not a known minor bump.
    const majors = (lines: string[]) => new Map(lines.map((l) => [PINNED_USES.exec(l)?.[1] ?? '', /#\s*v?(\d+)(?:\.\d+)*\b/.exec(l)?.[1] ?? null]))
    const was = majors(removed)
    for (const [action, major] of majors(added)) if (major === null || was.get(action) === null || major !== was.get(action)) return false
  }
  return true
}

/** Prices, dates and hours, legal text, plan limits: a confident wrong fact passes every layout check. */
function factsItem(files: readonly PrCheckFile[], headDate: string | null | undefined, deletedCopyNote: boolean, unreadUi: readonly string[]): PrCheckItem {
  const all = factChanges(files, { headDate }).map((c) => (deletedCopyNote || (!c.deletedFile && !c.deletedBlock) ? c : { ...c, deletedFile: undefined, deletedBlock: undefined }))
  // Copy deleted with its file, or with a panel removed whole from a kept file (a feature removed
  // whole), is expected: noted, never a hold (#1411).
  const gone = all.filter((c) => (c.deletedFile || c.deletedBlock) && !c.auto)
  const changes = all.filter((c) => !c.auto && !c.deletedFile && !c.deletedBlock)
  const bumps = all.filter((c) => c.auto)
  const goneFiles = gone.some((c) => c.deletedFile)
  const gonePanels = gone.some((c) => c.deletedBlock)
  const goneWhat = goneFiles && gonePanels ? 'files and panels' : gonePanels ? (gone.length === 1 ? 'panel' : 'panels') : gone.length === 1 ? 'file' : 'files'
  const goneWhere = goneFiles && gonePanels ? 'files and panels this change deletes whole' : gonePanels ? 'panels this change removes whole' : 'files this change deletes'
  const goneNote = gone.length > 0 ? ` ${gone.length} more went with ${goneWhere} (${gone.slice(0, 2).map((c) => c.file).join(', ')}${gone.length > 2 ? ' and others' : ''}): noted, not held.` : ''
  // A legal, plan, copy or screen file GitHub sent no diff for was not read: "none changed" would be a
  // guess. The same line and number as the design rules, when their list holds these files too.
  const unread = files.filter((f) => f.patch === null && f.status !== 'removed' && !(f.status === 'renamed' && f.changes === 0) && carriesFacts(f.filename)).map((f) => f.filename)
  if (changes.length === 0 && unread.length > 0) {
    return { id: 'facts', status: 'not_checked', label: 'Content facts: not all read', detail: noDiffLine(unread.every((f) => unreadUi.includes(f)) ? unreadUi : unread) }
  }
  if (changes.length === 0 && bumps.length === 0 && gone.length > 0) {
    return {
      id: 'facts',
      status: 'pass',
      label: `Content facts: ${gone.length} removed with deleted ${goneWhat}`,
      detail: `Only copy in ${goneFiles ? (gonePanels ? 'files and panels' : 'files') : 'panels'} this change deletes whole went (${gone[0]!.file}). A feature removed with its words: noted, not held.`,
      facts: gone.slice(0, 20).map((c) => ({ file: c.file, line: c.line, before: c.before, after: c.after })),
    }
  }
  if (changes.length === 0 && bumps.length > 0) {
    return {
      id: 'facts',
      status: 'pass',
      label: `Content facts: ${bumps.length} date ${bumps.length === 1 ? 'stamp' : 'stamps'} updated`,
      detail: `Only a "last updated" date moved, to the day of the latest commit (${bumps[0]!.file}:${bumps[0]!.line}). Nothing to check.`,
      facts: bumps.slice(0, 20).map((c) => ({ file: c.file, line: c.line, before: c.before, after: c.after })),
    }
  }
  if (changes.length === 0) return { id: 'facts', status: 'not_needed', label: 'Content facts: none changed', detail: 'No price, date, opening hours, legal text or plan limit changed.' }
  const first = changes[0]!
  const kind = (c: typeof first) => (c.why === 'legal' ? 'legal or tax text' : c.why === 'plan' ? 'a plan, price or limit' : 'a fact in the copy')
  return {
    id: 'facts',
    status: 'fail',
    label: `Content facts: ${changes.length} changed`,
    detail: `It changes ${kind(first)} (${first.file}:${first.line}): "${first.before}" → "${first.after}". The owner checks facts before they ship.${changes.length > 1 ? ` And ${changes.length - 1} more.` : ''}${goneNote}`,
    facts: changes.slice(0, 20).map((c) => ({ file: c.file, line: c.line, before: c.before, after: c.after })),
  }
}

/**
 * Fixes folded into this PR. A review that said hold or fix first holds the PR until a person decides
 * the hold in Mushi Mushi on the member's head (D22 as changed 2026-12-10, review r3 P0-2: a batch's
 * "Resolved <id>" line explains, it never clears). A high-risk member also needs a person's read of
 * its diff (ADR 0132), and a member the quality gate held an owner's approval (ADR 0102).
 */
function foldedItem(folded: readonly FoldedFix[]): PrCheckItem {
  if (folded.length === 0) return { id: 'folded_fixes', status: 'not_needed', label: 'Folded fixes: none listed', detail: 'This pull request lists no Mushi report.' }
  const held = folded.filter((f) => isHeldVerdict(f.verdict))
  const open = held.filter((f) => (f.person ?? null) !== 'cleared')
  const unread = folded.filter((f) => f.verdict === null)
  const short = (id: string) => id.slice(0, 8)
  // The held members' attempts: a person's decision on one of them checks this pull request again.
  const heldIds = held.map((f) => f.attemptId).filter((id): id is string => !!id)
  // heldUndecided: a held member no person cleared; its failure fails the check in every mode (D28, conclusionFor).
  const evidence = heldIds.length > 0 ? { evidence: { heldAttemptIds: heldIds.slice(0, 40), ...(open.length > 0 ? { heldUndecided: true } : {}) } } : open.length > 0 ? { evidence: { heldUndecided: true } } : {}
  const decideAt = (f: FoldedFix) => (f.decideUrl ? ` Decide it here: ${f.decideUrl}` : ' Decide it in Mushi Mushi: Fixes, Shipped past a hold.')
  // ADR 0132: a high-risk member merges only after a person read its diff, folded or not.
  const unreadHigh = folded.filter((f) => f.diffRead?.need.required && f.diffRead.status !== 'read')
  if (unreadHigh.length > 0) {
    const first = unreadHigh[0]!
    return {
      id: 'folded_fixes',
      status: 'fail',
      label: `Folded fixes: ${unreadHigh.length} of ${folded.length} not read by a person`,
      detail: `Open the diff and read it before merging this change: the fix for report ${short(first.reportId)} touches ${areaWords(first.diffRead!.need.areas)}${unreadHigh.length > 1 ? `, and ${unreadHigh.length - 1} more high-risk fix${unreadHigh.length === 2 ? '' : 'es'} wait too` : ''}. Open it in Mushi Mushi, or review its pull request on GitHub.`,
      ...evidence,
    }
  }
  // S-D: a fold carries its members past Mushi's quality gate unless the fold itself checks them.
  // A member the gate held needs an owner's approval (ADR 0102); a "Resolved" line is not enough.
  const qualityHeld = folded.filter((f) => f.quality && f.quality.verdict !== 'ship' && !f.quality.approved)
  if (qualityHeld.length > 0) {
    const first = qualityHeld[0]!
    return {
      id: 'folded_fixes',
      status: 'fail',
      label: `Folded fixes: ${qualityHeld.length} of ${folded.length} the quality gate held`,
      detail: `The quality gate ${first.quality!.verdict === 'hold' ? 'held' : 'asked a person about'} the fix for report ${short(first.reportId)}${qualityHeld.length > 1 ? ` and ${qualityHeld.length - 1} more` : ''}, and no owner approved it. Approve it in Mushi Mushi with a reason, or leave it out of this pull request.`,
      ...evidence,
    }
  }
  // fold-holds.ts: a held fix the batch carries without listing it (#1418 carried held #1414).
  const unlisted = held.filter((f) => f.unlistedPr != null)
  if (unlisted.length > 0) {
    const first = unlisted[0]!
    return {
      id: 'folded_fixes',
      status: 'fail',
      label: `Folded fixes: ${unlisted.length} held ${unlisted.length === 1 ? 'fix' : 'fixes'} not listed`,
      detail: `This pull request changes every file of fix #${first.unlistedPr} (report ${short(first.reportId)}), which the AI review said ${first.verdict === 'hold' ? 'hold' : 'fix first'} on, and does not list it${unlisted.length > 1 ? `; ${unlisted.length - 1} more like it` : ''}. If it carries that fix, add "Mushi report: ${first.reportId}"; a person then decides the hold in Mushi Mushi.${decideAt(first)} If it does not, add "Not in this batch: #${first.unlistedPr}".`,
      ...evidence,
    }
  }
  // A person said it needs a fix: it stays out until a new fix comes.
  const needsFix = open.filter((f) => f.person === 'needs_fix')
  if (needsFix.length > 0) {
    const first = needsFix[0]!
    return {
      id: 'folded_fixes',
      status: 'fail',
      label: `Folded fixes: ${needsFix.length} of ${folded.length} a person said ${needsFix.length === 1 ? 'needs' : 'need'} a fix`,
      detail: `A person said the fix for report ${short(first.reportId)} needs a fix${needsFix.length > 1 ? `, and ${needsFix.length - 1} more` : ''}. Take it out of this pull request, or ship a new fix for it first.`,
      ...evidence,
    }
  }
  if (open.length > 0) {
    const first = open[0]!
    return {
      id: 'folded_fixes',
      status: 'fail',
      label: `Folded fixes: ${open.length} of ${folded.length} held, no person decided`,
      detail: `The AI review said ${first.verdict === 'hold' ? 'hold' : 'fix first'} on report ${short(first.reportId)}${open.length > 1 ? ` and ${open.length - 1} more` : ''}. A person decides whether it ships: choose "Fine to ship" or "Needs a fix".${decideAt(first)}${first.explained ? ' This pull request says how it was resolved; that helps the person decide, it does not decide.' : ''}`,
      ...evidence,
    }
  }
  if (unread.length > 0) {
    return { id: 'folded_fixes', status: 'not_checked', label: `Folded fixes: ${unread.length} never reviewed`, detail: `The AI review never finished on report ${short(unread[0]!.reportId)}${unread.length > 1 ? ` and ${unread.length - 1} more` : ''}, so nobody checked ${unread.length === 1 ? 'it' : 'them'}.`, ...evidence }
  }
  return {
    id: 'folded_fixes',
    status: 'pass',
    label: `Folded fixes: ${folded.length} reviewed`,
    detail: held.length > 0 ? "Every folded fix's latest AI review said merge, or a person decided its hold in Mushi Mushi." : "Every folded fix's latest AI review said merge.",
    ...evidence,
  }
}

const SCREEN_CODE = /\.(tsx|jsx|vue|svelte|astro|html|mdx)$/i
const SERVER_CODE = /\.([cm]?[jt]sx?|py|go|rb|php)$/i

/**
 * The Policies item. With a setup link (release flag setup_gap_off_pr), a permission change Mushi
 * could not check only because the app has no recent Security scan is a setup gap, not a finding:
 * an advisory Not checked that links to the scan and counts in policies coverage (lead 2026-12-06).
 */
function policiesItem(files: readonly PrCheckFile[], p: NonNullable<PrCheckInput['policyScan']>, now: Date): PrCheckItem {
  const item: PrCheckItem = { id: 'policies', ...blastRadiusItem(files, p.scan, now, { scanWithoutRefsAt: p.scanWithoutRefsAt ?? null }) }
  if (item.status !== 'not_checked' || !p.setupUrl) return item
  return {
    ...item,
    advisory: true,
    label: p.scanWithoutRefsAt ? 'Policies: not checked (scan predates policy references)' : 'Policies: not checked (no Security scan)',
    detail: `${item.detail} Scan it in Mushi Mushi (Security, Scan now): ${p.setupUrl}`,
    evidence: { ...(item.evidence ?? {}), setup: 'security_scan' },
  }
}

/** Said when nobody gave a reason: a change Mushi Mushi could not read whole never reaches a capture. */
const SCREENS_NOT_READ = 'The screens were not compared, because Mushi Mushi could not read the whole change.'

export function evaluatePrCheck(input: PrCheckInput): PrCheckResult {
  const { files, policy } = input
  // A list Mushi could not read in full is treated as a screen change it could not check (ADR 0102).
  const uiTouched = !input.filesComplete || files.some((f) => isUiPath(f.filename))
  const rules = prRuleHits(files)
  const screenCode = files.some((f) => SCREEN_CODE.test(f.filename))
  const anyCode = screenCode || files.some((f) => SERVER_CODE.test(f.filename))

  let screens: PrCheckItem
  if (!uiTouched) {
    screens = { id: 'screens', status: 'not_needed', label: 'Screens: no screen changed', detail: 'No screen, style or copy file changed.' }
  } else if (input.screens.state === 'pair') {
    const q = screensCheck(input.screens.pair, true, policy, { pairwise: input.pairwise })
    // A page Mushi could not compare asks a person: here that is Not checked, never a pass.
    screens = { id: 'screens', status: q.status === 'needs_person' ? 'not_checked' : q.status === 'fail' ? 'fail' : 'pass', label: q.label, detail: q.detail, evidence: q.evidence }
    // ADR 0122 (lead 2026-12-05): a side-by-side look that never came is not a hold and never stops a
    // merge. Only when it is the screens' sole gap; any other Not checked page keeps its weight.
    const waits = (q.evidence?.notChecked ?? []) as Array<{ path: string; why: string }>
    if (input.pairwiseTimedOut && input.filesComplete && screens.status === 'not_checked' && waits.length > 0 && waits.every((n) => n.why === 'comparing')) {
      screens = {
        ...screens,
        advisory: true,
        label: 'Screens not compared (timed out)',
        detail: `Screens not compared (timed out): the side-by-side look at ${waits.map((n) => n.path).slice(0, 3).join(', ')} did not finish within 3 hours of the capture. This does not hold the change or stop its merge; press Check again to compare.`,
      }
    }
  } else if (input.screens.state === 'setup' && input.filesComplete) {
    screens = {
      id: 'screens',
      status: 'not_checked',
      advisory: true,
      label: 'Screens: not compared (no serve command set)',
      detail: `Screens not compared: no serve command set for this app. Set how your app is served in Mushi Mushi (Fixes, All attempts, Fix screens): ${input.screens.settingsUrl}`,
      evidence: { setup: 'serve_command' },
    }
  } else if (input.screens.state === 'setup') {
    screens = { id: 'screens', status: 'not_checked', label: 'Screens: not compared', detail: input.screens.why, evidence: { setup: 'serve_command' } }
  } else if (input.screens.state === 'waiting') {
    screens = { id: 'screens', status: 'not_checked', label: 'Screens: being captured', detail: input.screens.note }
  } else {
    screens = { id: 'screens', status: 'not_checked', label: 'Screens: not compared', detail: input.screens.why.trim() || SCREENS_NOT_READ }
  }

  const design = designRulesCheck(files.map((f) => ({ filename: f.filename, patch: f.patch })), files.some((f) => isUiPath(f.filename)), policy)
  const designItem: PrCheckItem = {
    id: 'design_rules',
    status: design.status === 'needs_person' ? 'not_checked' : design.status,
    label: design.label,
    detail: design.detail,
    evidence: design.evidence,
  }

  // The same files as the design rules name: the two items never show two numbers for one gap.
  const unreadUi = files.filter((f) => f.patch === null && isUiPath(f.filename)).map((f) => f.filename)
  const checks: PrCheckItem[] = [
    screens,
    designItem,
    ruleItem('comprehension', rules.hits, screenCode, rules.unread, unreadUi.length >= rules.unread.length ? unreadUi : rules.unread),
    ruleItem('destructive', rules.hits, anyCode, rules.unread),
    ciConfigItem(files, input.rulesAdvisory === true),
    factsItem(files, input.headDate, input.deletedCopyNote === true, unreadUi),
    foldedItem(input.folded ?? []),
  ]
  if (input.policyScan) checks.push(policiesItem(files, input.policyScan, input.now ?? new Date()))
  if (input.migrationSafety) checks.push({ id: 'migrations', ...migrationSafetyItem(files) })
  if (input.testWeakening) checks.push({ id: 'tests', ...testWeakeningItem(files, input.testWeakening.agentPr) })
  if (input.guards) checks.push({ id: 'guards', ...guardsItem(files, input.guards.live, { agentPr: input.guards.agentPr }) })
  if (input.apiContract) checks.push({ id: 'api_contract', ...apiContractItem(files, input.apiContract) })

  // Release flag pr_check_rules_advisory (ADR 0116 Block promotion, lead 2026-12-06): an agent
  // sample of 40 holds found these rules wrong more often than right (design rules 0 of 8, destructive
  // 0 of 2, easy to understand 0 of 1). Until a new sample shows them precise, what they find is
  // shown and counted but never holds.
  if (input.rulesAdvisory) {
    for (const c of checks) {
      if (c.status === 'fail' && ADVISORY_RULE_ITEMS.has(c.id)) {
        c.advisory = true
        c.detail = `${c.detail} ${ADVISORY_RULE_NOTE}`
      }
    }
  }

  const reasons: string[] = []
  for (const c of checks) if (c.status === 'fail' && !c.advisory) reasons.push(c.detail)
  if (!input.filesComplete) reasons.push('This pull request is larger than one check reads (3,000 files, or 2 million characters of changes), so the rest was not checked. Look at it yourself, or split it.')
  for (const c of checks) if (c.status === 'not_checked') reasons.push(c.detail)
  for (const c of checks) if (c.status === 'fail' && c.advisory) reasons.push(c.detail)

  const outcome: PrCheckOutcome = checks.some((c) => c.status === 'fail' && !c.advisory)
    ? 'hold'
    : !input.filesComplete || checks.some((c) => c.status === 'not_checked')
      ? 'not_checked'
      : 'pass'
  return { outcome, checks, reasons: [...new Set(reasons)].slice(0, 30), uiTouched }
}

// ─────────────────────────────────────────────────────────────────────────────
// The GitHub check run
// ─────────────────────────────────────────────────────────────────────────────

export type CheckConclusion = 'success' | 'failure' | 'neutral' | 'action_required'

export interface PrCheckOverride {
  by: string
  reason: string
}

/**
 * An owner's override of an earlier head carries to this head only when every item that holds or
 * was not checked here is one Mushi can compare line by line (rule hits or content facts) and each
 * of its flagged lines is byte-identical to a line the override covered (rule, file and line text;
 * line numbers may move). A screen, CI, folded-fix or policy item has no such lines, so it never
 * carries: a person looks again. Case: a main refresh that left the flagged lines alone.
 */
export function overrideCarries(
  overridden: ReadonlyArray<Pick<PrCheckItem, 'id' | 'status' | 'label' | 'hits' | 'facts'>>,
  next: ReadonlyArray<Pick<PrCheckItem, 'id' | 'status' | 'label' | 'hits' | 'facts'>>,
): boolean {
  const prints = (items: typeof next): Set<string> | null => {
    const out = new Set<string>()
    for (const c of items) {
      if (c.status !== 'fail' && c.status !== 'not_checked') continue
      if (!c.hits?.length && !c.facts?.length) return null
      // The label carries the count ("2 problems"), so a hit beyond the stored 40 still changes it.
      out.add(`${c.id}\u0000label\u0000${c.label}`)
      for (const h of c.hits ?? []) out.add(`${c.id}\u0000hit\u0000${h.rule}\u0000${h.file}\u0000${h.text}`)
      for (const f of c.facts ?? []) out.add(`${c.id}\u0000fact\u0000${f.file}\u0000${f.before}\u0000${f.after}`)
    }
    return out
  }
  const now = prints(next)
  const then = prints(overridden)
  if (!now || !then || now.size === 0) return false
  for (const p of now) if (!then.has(p)) return false
  return true
}

const CARRIED_PREFIX = /^Carried from [0-9a-f]{7}: /

/** The stored reason of a carried override: the head it came from, then the person's own words. */
export function carriedOverrideReason(fromHeadSha: string, reason: string): string {
  return `Carried from ${fromHeadSha.slice(0, 7)}: ${reason.replace(CARRIED_PREFIX, '')}`.slice(0, 500)
}

/** What the outcome means on GitHub in this mode. */
export function conclusionFor(outcome: PrCheckOutcome, mode: QualityMode, override: PrCheckOverride | null, advisoryOnly = false, heldUndecided = false): CheckConclusion {
  if (override) return 'success'
  if (outcome === 'pass') return 'success'
  // D28 (lead, 2026-12-10): a fix the AI review held, carried with no person's decision, fails in every
  // mode Mushi check runs in. It is Mushi's own person gate on its fixes, not the app's PR policy.
  if (heldUndecided && mode !== 'off') return 'failure'
  if (mode !== 'block') return 'neutral'
  // Only advisory gaps (a side-by-side look that timed out): neutral, never a stop (ADR 0122).
  if (outcome === 'not_checked' && advisoryOnly) return 'neutral'
  return outcome === 'hold' ? 'failure' : 'action_required'
}

/** The Folded fixes item failed on a fix the AI review held that no person cleared (its evidence says so). */
function heldUndecidedIn(checks: ReadonlyArray<Pick<PrCheckItem, 'id' | 'status' | 'evidence'>> | null | undefined): boolean {
  return (checks ?? []).some((c) => c.id === 'folded_fixes' && c.status === 'fail' && (c.evidence as { heldUndecided?: unknown } | undefined)?.heldUndecided === true)
}

/** The console's status words (docs/DESIGN-SYSTEM.md): a hold is "Needs you", its reason says "Held". */
export const OUTCOME_WORD: Record<PrCheckOutcome, string> = { pass: 'OK', hold: 'Needs you', not_checked: 'Not checked' }
const STATUS_WORD: Record<PrCheckItemStatus, string> = { pass: 'OK', fail: 'Needs you', not_checked: 'Not checked', not_needed: 'OK' }

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** Text from the PR (file names, lines) never breaks out of the table or a code span, and shows no picture. */
const cell = (s: string) =>
  textOnly(s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/`/g, "'").replace(/[\r\n]+/g, ' '))

/** A check's reason, cut for the table. The note on renamed links (ADR 0152) and left-out addresses comes after the cut, so a long reason never hides it. */
function whyWithNote(c: PrCheckItem): string {
  const note = typeof c.evidence?.renamed === 'string' ? c.evidence.renamed : ''
  return note ? `${cut(c.detail.replace(note, '').trim(), 300)} ${cut(note, 300)}`.trim() : cut(c.detail, 300)
}

/** The check run's title, summary and detail text. */
export function checkRunOutput(
  r: Pick<PrCheckResult, 'outcome' | 'checks' | 'reasons'>,
  opts: {
    mode: QualityMode
    override: PrCheckOverride | null
    detailsUrl: string
    /** A Mushi fix PR's expectation contract (ADR 0124): shown first; changes no conclusion. */
    expectation?: Expectation | null
  },
): { conclusion: CheckConclusion; title: string; summary: string; text: string } {
  const heldUndecided = heldUndecidedIn(r.checks)
  const base = conclusionFor(r.outcome, opts.mode, opts.override, onlyAdvisoryGaps(r.checks), heldUndecided)
  // An advisory finding never holds, but a head with one is not a plain OK on GitHub either.
  const conclusion: CheckConclusion = base === 'success' && !opts.override && r.checks.some((c) => c.status === 'fail' && c.advisory) ? 'neutral' : base
  const screensNotNeeded = r.checks.find((c) => c.id === 'screens')?.status === 'not_needed'
  const lead = r.reasons[0] ?? (screensNotNeeded ? 'No screen changed, and nothing Mushi Mushi checked got worse.' : 'Nothing Mushi Mushi checked got worse.')
  const title = opts.override
    ? cut(`Overridden by ${opts.override.by}: ${opts.override.reason}`, 120)
    : cut(`${OUTCOME_WORD[r.outcome]}: ${r.outcome === 'hold' ? 'held. ' : ''}${lead}`, 120)
  const lines: string[] = []
  if (opts.expectation) lines.push(expectationMarkdown(opts.expectation), '', '### What Mushi Mushi checked', '')
  if (opts.override) {
    lines.push(`**Overridden** by ${cell(opts.override.by)}: ${cell(opts.override.reason)}`, '', `Without the override this head is **${OUTCOME_WORD[r.outcome]}**.`, '')
    if (CARRIED_PREFIX.test(opts.override.reason)) lines.push('The override was carried from an earlier head: every flagged line is the same as the lines it covered.', '')
  } else if (r.outcome !== 'pass' && opts.mode !== 'block') {
    lines.push(heldUndecided
      ? `Report only: this app's Mushi check does not block merges, except for a fix the AI review held: a person decides it in Mushi Mushi before this pull request merges.`
      : `Report only: this app's Mushi check does not block merges.`, '')
  }
  lines.push('| Check | Result | Why |', '| --- | --- | --- |')
  for (const c of r.checks) lines.push(`| ${cell(c.label)} | ${c.status === 'fail' && c.advisory ? 'Note' : STATUS_WORD[c.status]} | ${cell(whyWithNote(c))} |`)
  lines.push('', `See it, check again or override with a reason in Mushi Mushi: ${opts.detailsUrl}`)
  const hits = r.checks.flatMap((c) => c.hits ?? [])
  const facts = r.checks.flatMap((c) => c.facts ?? [])
  const parts: string[] = []
  if (facts.length) {
    parts.push('Content facts changed, side by side:', '', '| Where | Before | After |', '| --- | --- | --- |', ...facts.slice(0, 30).map((f) => `| \`${cell(f.file)}:${f.line}\` | ${cell(f.before)} | ${cell(f.after)} |`), '')
  }
  if (hits.length) parts.push('Every problem, by file and line:', '', ...hits.slice(0, 60).map((h) => `- \`${cell(h.file)}:${h.line}\` ${cell(h.message)}`))
  const text = parts.join('\n')
  return { conclusion, title, summary: cut(lines.join('\n'), 60000), text: cut(text, 60000) }
}

/** The in-progress check while a worker captures the screens. */
export function waitingOutput(
  note: string,
  after = 'The result replaces this when both sides are scored. If no worker takes it within 3 hours, it says Not checked and why.',
): { title: string; summary: string } {
  return { title: cut(`Checking: ${note}`, 120), summary: `${textOnly(note)}\n\n${after}` }
}

// ─────────────────────────────────────────────────────────────────────────────
// Coverage: how often an item was really checked, per app
// ─────────────────────────────────────────────────────────────────────────────

export interface ItemCoverage {
  /** Finished checks where the item had something to check. */
  touched: number
  /** It was compared: pass or hold. */
  compared: number
  /** Not checked because of the app's setup (no serve command, no Security scan). */
  unconfigured: number
  /** Not checked for any other reason (capture failed, timed out, fork, file list incomplete). */
  notCompared: number
}

type CoverageRow = { status?: string | null; ui_touched?: boolean | null; checks?: unknown }

function itemCoverage(rows: ReadonlyArray<CoverageRow>, id: 'screens' | 'policies', touched: (r: CoverageRow) => boolean): ItemCoverage {
  const out: ItemCoverage = { touched: 0, compared: 0, unconfigured: 0, notCompared: 0 }
  for (const r of rows) {
    if (r.status !== 'done' || !touched(r)) continue
    const c = (Array.isArray(r.checks) ? r.checks : []).find((x) => (x as { id?: unknown }).id === id) as { status?: string; evidence?: { setup?: unknown } } | undefined
    if (!c || c.status === 'not_needed') continue
    out.touched++
    if (c.status === 'pass' || c.status === 'fail') out.compared++
    else if (typeof c.evidence?.setup === 'string') out.unconfigured++
    else out.notCompared++
  }
  return out
}

/**
 * Screens coverage of an app's finished checks that touched a screen, so a setup gap can't hide
 * behind advisory items (ADR 0116 Block promotion, lead 2026-12-06).
 */
export function screensCoverage(rows: ReadonlyArray<CoverageRow>): ItemCoverage {
  return itemCoverage(rows, 'screens', (r) => r.ui_touched === true)
}

/** Policies coverage of an app's finished checks whose SQL changed a permission. */
export function policiesCoverage(rows: ReadonlyArray<CoverageRow>): ItemCoverage {
  return itemCoverage(rows, 'policies', () => true)
}
