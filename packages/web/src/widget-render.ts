/**
 * FILE: packages/web/src/widget-render.ts
 * PURPOSE: Stateless view layer for the MushiWidget panel. `renderView(ctx)`
 *          returns one HTML string per panel region; the class patches only the
 *          regions whose string changed (Plan 018 §1.3, "patch, don't rebuild").
 *
 * OVERVIEW:
 * - Regions: `header` (title, Your reports pill, overflow menu, close), `lead`
 *   (the stable top of the scroll area — the report textarea, the detail
 *   card), `body` (everything else that scrolls) and `footer` (the sticky
 *   action row: Send, Done, the reply composer).
 * - Every interactive element carries `data-action` (+ `data-value`); the class
 *   handles them with one delegated listener, so a patched region needs no
 *   re-binding.
 * - Reporter-facing status, timeline and generic UI copy comes from
 *   `@mushi-mushi/core/reporter-ui` (shared with React Native); this file never
 *   shows an internal status, category or severity.
 *
 * DEPENDENCIES: @mushi-mushi/core (types + reporter-ui), ./i18n, ./widget-helpers.
 */
import type {
  MushiCrossAppReport,
  MushiCustomCategory,
  MushiLeaderboardEntry,
  MushiReportCategory,
  MushiReportFeeling,
  MushiReporterComment,
  MushiReporterReport,
  MushiTesterReputation,
  MushiWidgetConfig,
} from '@mushi-mushi/core';
import { MUSHI_REPORT_FEELINGS } from '@mushi-mushi/core';
import {
  reporterCopy,
  type ReporterCopy,
} from '@mushi-mushi/core/reporter-ui';
import type { MushiLocale } from './i18n';
import { en } from './i18n/en';
import type * as Views from './widget-views';
import { icon, TYPE_ICON_IDS, type WidgetIconName } from './widget-icons';
import {
  buildBrandFooterHref,
  DESCRIPTION_MAX_LENGTH,
  escapeHtml,
  formatReceiptTime,
  formatRelativeTime,
  readPlatform,
  renderAppIconHtml,
  submitShortcutKey,
} from './widget-helpers';
import type {
  AssistantTurn,
  NotSentKind,
  PendingReply,
  ScreenshotErrorReason,
  WidgetCallbacks,
  WidgetRewardsState,
  WidgetStep,
  WidgetSubmitOutcome,
  WidgetTimelineEvent,
} from './widget-helpers';

export interface WidgetRenderCtx {
  /** Lazily loaded Your reports + overflow views; null until the chunk arrives. */
  views: typeof Views | null;
  /** The views chunk could not be loaded: offer Try again instead of a skeleton. */
  viewsFailed?: boolean;
  config: Required<MushiWidgetConfig>;
  locale: MushiLocale;
  /** Reporter-facing copy from core, already resolved to the widget locale. */
  rc: ReporterCopy;
  /** Base locale code (`en`, `ja`…) for core's reporter helpers. */
  lang: string;
  step: WidgetStep;
  callbacks: WidgetCallbacks;
  // ─── Report screen ─────────────────────────────────────────────
  /** Selected type chip: a built-in id, `idea`, a custom category id, or null. */
  chip: string | null;
  intent: string | null;
  /** The optional "What happened?" choice, or null (skipped). */
  feeling: MushiReportFeeling | null;
  /** Current description text (kept in sync on input). */
  draftLength: number;
  canSend: boolean;
  /** Characters still needed before Send goes through (0 when ready). */
  charsNeeded: number;
  /** Send was pressed below the minimum: the meter turns red until it is met. */
  lengthNudge: boolean;
  /** Shake the meter once (the render right after the refused Send). */
  nudgeShake: boolean;
  /** The header BETA chip's disclosure is open. */
  betaOpen: boolean;
  submitting: boolean;
  screenshotCapturing: boolean;
  screenshotAttached: boolean;
  screenshotPreview: string | null;
  previewOpen: boolean;
  /** Send captured the screenshot just now; ask the reporter to check it and Send again. */
  screenshotReview: boolean;
  screenshotHint: string | null;
  screenshotAvailable: boolean;
  elementAvailable: boolean;
  screenshotError: boolean;
  screenshotErrorReason: ScreenshotErrorReason | null;
  elementSelected: boolean;
  elementCapturing: boolean;
  elementError: boolean;
  allowScreenshotRemove: boolean;
  identifiedUser: { name?: string; email?: string } | null;
  // ─── Receipt ───────────────────────────────────────────────────
  lastReportId: string | null;
  submittedAt: Date | null;
  lastSubmitQueuedOffline: boolean;
  lastSubmitFailureKind: WidgetSubmitOutcome['failureKind'];
  lastSubmitScreenshotDropped: boolean;
  /** The last submit was stopped on the device; shown on the report step. */
  submitNotSent: NotSentKind | null;
  /** Reporter channels the host enabled and the server has configured. */
  channels: { email: boolean; push: boolean; emailPrefill: string };
  emailOptInOpen: boolean;
  emailState: 'idle' | 'saving' | 'saved' | 'invalid' | 'error';
  pushState: 'idle' | 'asking' | 'on' | 'error';
  // ─── Your reports ──────────────────────────────────────────────
  reporterReports: MushiReporterReport[];
  listLoading: boolean;
  reporterError: string | null;
  selectedReportId: string | null;
  reporterComments: MushiReporterComment[];
  timeline: WidgetTimelineEvent[] | null;
  pendingReplies: PendingReply[];
  threadLoading: boolean;
  threadError: string | null;
  actionPending: boolean;
  actionError: string | null;
  unreadCount: number;
  /** A floating launcher is on screen and the host allows hiding it for the visit. */
  launcherDismissible: boolean;
  // ─── Header ────────────────────────────────────────────────────
  showMoreNav: boolean;
  pageFaviconHref: string | null;
  sdkFreshness: { latest: string | null; current: string; deprecated: boolean; message?: string | null } | null;
  brandRef: string | null;
  // ─── Secondary views (behind the overflow menu) ────────────────
  rewardsState: WidgetRewardsState | null;
  testerReputation: MushiTesterReputation | null;
  testerInfo: { id: string; public_handle: string | null; display_name: string | null } | null;
  testerJwt: string | null;
  globalLeaderboardLoading: boolean;
  globalLeaderboard: MushiLeaderboardEntry[] | null;
  leaderboardLoading: boolean;
  leaderboardEntries: Array<{ display_name: string; tier_name: string | null; total_points: number; points_30d: number }> | null;
  crossAppLoading: boolean;
  crossAppReports: MushiCrossAppReport[] | null;
  featureBoard: Array<Record<string, unknown>>;
  assistantTurns: AssistantTurn[];
  assistantSending: boolean;
  assistantError: string | null;
  resolveCustomCategory: (id: string) => MushiCustomCategory | undefined;
}

/** The HTML of every panel region for the current view. */
export interface ViewRegions {
  header: string;
  lead: string;
  /** Report screen only: the length meter under the textarea (re-rendered per keystroke). */
  meter?: string;
  body: string;
  footer: string;
}

const esc = escapeHtml;

function btn(action: string, label: string, cls = '', extra = ''): string {
  return `<button type="button" class="${cls}" data-action="${action}"${extra}>${label}</button>`;
}

export function renderView(ctx: WidgetRenderCtx): ViewRegions {
  if (ctx.step === 'report') return reportView(ctx);
  if (ctx.step === 'success') return successView(ctx);
  const v = ctx.views;
  if (!v) return loadingView(ctx);
  switch (ctx.step) {
    case 'reports': return v.reportsView(ctx);
    case 'report-detail': return v.detailView(ctx);
    case 'assistant': return v.assistantView(ctx);
    case 'roadmap': return v.roadmapView(ctx);
    case 'leaderboard': return v.leaderboardView(ctx);
    case 'account': return v.accountView(ctx);
    case 'cross-app-reports': return v.crossAppView(ctx);
  }
}

/** Steps whose views load on demand (dist/chunks/widget-views-*.js). */
export const LAZY_STEPS: ReadonlySet<WidgetStep> = new Set(['reports', 'report-detail', 'assistant', 'roadmap', 'leaderboard', 'account', 'cross-app-reports']);

/** Header + skeleton while the views chunk loads (one round trip, once per page), or Try again when it did not. */
function loadingView(ctx: WidgetRenderCtx): ViewRegions {
  const f = ctx.locale.flows;
  const { loadError, retry } = ctx.rc.ui;
  const body = ctx.viewsFailed
    ? `<p class="mushi-error-inline" role="alert">${esc(loadError)} ${btn('retry-views', esc(retry), 'mushi-link-btn')}</p>`
    : skeleton(f.reports.loading);
  const title = ctx.step === 'report-detail' ? ctx.locale.panel.reportTitle : ctx.step === 'reports' ? f.reports.title : '';
  return { header: renderHeader(ctx, title, true), lead: '', body, footer: '' };
}

/** Render helpers the lazy views share with this module, passed in so the chunk never imports runtime code from the main entry. */
export const renderKit = {
  esc: escapeHtml,
  btn,
  renderHeader,
  chipLabel,
  skeleton,
  formatRelativeTime,
  renderAppIconHtml,
};
export type RenderKit = typeof renderKit;

// ─── Header ────────────────────────────────────────────────────────

/** Overflow destinations, shown only when the host enabled them. */
function menuItems(ctx: WidgetRenderCtx): string[] {
  const mn = ctx.locale.step1.moreNav;
  const items: string[] = [];
  if (ctx.callbacks.assistantEnabled) items.push(btn('assistant', esc(ctx.callbacks.assistantLabel || ctx.locale.assistant.defaultLabel), 'mushi-menu-item', ' role="menuitem"'));
  if (ctx.callbacks.onFeatureBoardRequest) items.push(btn('roadmap', esc(mn.communityIdeas), 'mushi-menu-item', ' role="menuitem"'));
  if (ctx.rewardsState) items.push(btn('open-leaderboard', esc(mn.leaderboard), 'mushi-menu-item', ' role="menuitem"'));
  // Only for a person who is already signed in: there is no way to sign in from here.
  if (ctx.testerInfo) {
    items.push(btn('open-account', esc(ctx.testerInfo.public_handle ?? ctx.testerInfo.display_name ?? mn.myAccount), 'mushi-menu-item', ' role="menuitem"'));
  }
  return items;
}

function renderHeader(ctx: WidgetRenderCtx, title: string, back = false): string {
  const p = ctx.locale.panel;
  const home = ctx.step === 'report' || ctx.step === 'success';
  const n = ctx.unreadCount;
  const pill = home && ctx.callbacks.onReporterReportsRequest
    ? btn('reports', `${esc(p.yourReports)}${n ? ` <span class="mushi-badge">${esc(p.newCount.replace('{n}', String(n)))}</span>` : ''}`, 'mushi-pill-btn')
    : '';
  const items = home ? menuItems(ctx) : [];
  const menu = items.length
    ? `<div class="mushi-menu-wrap">${btn('toggle-more-nav', '⋯', 'mushi-icon-btn', ` aria-haspopup="menu" aria-expanded="${ctx.showMoreNav}" aria-label="${esc(p.moreOptions)}"`)}${ctx.showMoreNav ? `<div class="mushi-menu" role="menu">${items.join('')}</div>` : ''}</div>`
    : '';
  // On the report screen the picked type's icon replaces the host favicon (ADR 0070).
  const typeBadge = ctx.step === 'report' && ctx.chip && TYPE_ICON_IDS.has(ctx.chip)
    ? `<span class="mushi-header-type" aria-hidden="true">${icon(ctx.chip as WidgetIconName)}</span>`
    : '';
  const lead = back
    ? btn('back', '←', 'mushi-icon-btn', ` aria-label="${esc(ctx.locale.widget.back)}"`)
    : typeBadge || (ctx.pageFaviconHref
      ? `<img class="mushi-header-host-icon" src="${esc(ctx.pageFaviconHref)}" alt="" referrerpolicy="no-referrer" width="20" height="20" />`
      : '');
  const beta = ctx.step === 'report' && ctx.config.betaMode?.enabled ? renderBetaChip(ctx) : '';
  return `${lead}<h2 id="mushi-title" class="mushi-title">${esc(title)}</h2>${beta}${pill}${menu}${btn('close', '✕', 'mushi-icon-btn', ` aria-label="${esc(ctx.locale.widget.close)}"`)}`;
}

/**
 * The beta notice as a header chip (ADR 0070): one word in the header, the
 * message, contact link, perks and changelog in a disclosure under it. A
 * button, not a hover tooltip, so touch and keyboard users can open it.
 */
function renderBetaChip(ctx: WidgetRenderCtx): string {
  const strip = ctx.locale.flows.betaStrip;
  const chip = btn('toggle-beta', 'Beta', 'mushi-beta-chip', ` aria-expanded="${ctx.betaOpen}" aria-controls="mushi-beta-pop" aria-label="${esc(strip.ariaLabel)}"`);
  return ctx.betaOpen ? `${chip}${renderBetaStrip(ctx)}` : chip;
}

export function renderOutdatedBanner(ctx: WidgetRenderCtx): string {
  if (!ctx.sdkFreshness) return '';
  if (ctx.config.outdatedBanner === 'off' || ctx.config.outdatedBanner === 'console-only') return '';
  const { latest, current, deprecated, message } = ctx.sdkFreshness;
  if (!latest && !deprecated) return '';
  return `<div class="mushi-outdated" role="status"><strong>Mushi SDK ${esc(current)}</strong> ${latest ? `latest is ${esc(latest)}.` : 'needs attention.'}${message ? ` <span>${esc(message)}</span>` : ''}</div>`;
}

/** "Bug reports by Mushi Mushi" mark (see MushiWidgetConfig.brandFooter); new-tab link, click wired via data-action. */
export function renderBrandFooter(ctx: WidgetRenderCtx): string {
  if (ctx.config.brandFooter !== true) return '';
  return `<div class="mushi-brand-footer"><a class="mushi-brand-link" href="${esc(buildBrandFooterHref(ctx.brandRef))}" target="_blank" rel="noopener noreferrer" data-action="brand-footer">${esc(ctx.locale.flows.poweredBy)}<span aria-hidden="true"> ↗</span></a></div>`;
}

// ─── Report screen (§1.1) ─────────────────────────────────────────

/** Label of a type id — built-in, idea, or the host's custom category. */
function chipLabel(ctx: WidgetRenderCtx, id: string): string {
  if (id === 'idea' || id === 'feature') return ctx.config.featureRequestLabel || ctx.rc.categories.idea;
  const custom = ctx.resolveCustomCategory(id);
  if (custom) return custom.label;
  if (id === 'other') return ctx.locale.step1.categories.other;
  return (ctx.rc.categories as Record<string, string>)[id] ?? '';
}

/**
 * One report-type tile (ADR 0070): its colour, its icon, its label. A radio in
 * a roving-tabindex radiogroup; the checked tile (or the first) is the one Tab stop.
 */
function tile(ctx: WidgetRenderCtx, id: string, index: number, selected: string | null): string {
  const on = selected === id;
  const tab = on || (selected === null && index === 0) ? '0' : '-1';
  const custom = TYPE_ICON_IDS.has(id) ? undefined : ctx.resolveCustomCategory(id);
  const glyph = custom
    ? custom.icon ? `<span class="mushi-tile-emoji" aria-hidden="true">${esc(custom.icon)}</span>` : icon('other')
    : icon((TYPE_ICON_IDS.has(id) ? id : 'other') as WidgetIconName);
  return `<button type="button" class="mushi-tile" role="radio" aria-checked="${on}" tabindex="${tab}" data-action="chip" data-category="${esc(id)}"><span class="mushi-tile-ico">${glyph}</span><span class="mushi-tile-label">${esc(chipLabel(ctx, id))}</span><span class="mushi-tile-check" aria-hidden="true">${icon('check')}</span></button>`;
}

/** Textarea prompt for the picked type: the host's idea text, the locale's per-type prompt, then the old placeholders. */
function promptFor(ctx: WidgetRenderCtx): string {
  const s3 = ctx.locale.step3;
  const prompts = ctx.locale.panel.prompts ?? {};
  const id = ctx.chip;
  if (id === 'idea') return ctx.config.featureRequestDescription || prompts.idea || s3.featurePlaceholder;
  // Asked last and optional (owner's console audit, 2026-12-16). ① already asks what they were
  // trying to do and ② what happened, so the free text never asks either again, whatever the type.
  return ctx.locale.panel.details ?? en.panel.details ?? s3.descriptionPlaceholder;
}

/** What is enough to send, under the textarea; a check and the shortcut once Send can go. */
function renderMeter(ctx: WidgetRenderCtx): string {
  const max = ctx.draftLength > DESCRIPTION_MAX_LENGTH - 400
    ? `<span class="mushi-count-max">${ctx.draftLength}/${DESCRIPTION_MAX_LENGTH}</span>`
    : '';
  if (!ctx.charsNeeded) {
    // A phone has no Ctrl key: there it says that Send can go.
    const hint = esc(window.matchMedia?.('(pointer: coarse)').matches
      ? ctx.locale.panel.ready ?? ''
      : ctx.locale.step3.submitHint.replace('{key}', submitShortcutKey(readPlatform())));
    return `<span class="mushi-count ok" id="mushi-hint" data-role="hint">${icon('check')}<span>${hint}</span>${max}</span>`;
  }
  // No minimum length any more (owner's console audit, 2026-12-16): Send needs one thing, said in words.
  const need = needSomethingWords(ctx.locale);
  return `<span class="mushi-count${ctx.lengthNudge ? ' nudge' : ''}${ctx.nudgeShake ? ' shake' : ''}" id="mushi-hint" data-role="hint"><span>${esc(need)}</span>${max}</span>`;
}

/**
 * One follow-up question per report type. A built-in Bug asks "What happened?"
 * instead of its own quick picks (Crash, Wrong result, Unresponsive, Data loss),
 * which asked the same thing twice; the pick is derived from the answer so
 * `intent` keeps its meaning. Slow, Looks wrong and Confusing keep their picks,
 * which say where or what, and the type already says how it felt.
 */
/** What decides whether "What happened?" shows: the widget asks it before it has a full render context. */
export type FeelingCtx = Pick<WidgetRenderCtx, 'config' | 'chip' | 'locale' | 'resolveCustomCategory'>;

function feelingReplacesIntents(ctx: FeelingCtx): boolean {
  return ctx.chip === 'bug' && ctx.config.feelingStep !== false && !ctx.resolveCustomCategory('bug');
}

/** Bug's old quick picks by index (Crash, Wrong result, Unresponsive, Data loss) for each answer that implies one. */
const BUG_INTENT_FOR_FEELING: Partial<Record<MushiReportFeeling, number>> = {
  stuck_after_error: 0,
  not_expected: 1,
  numbers_dont_add_up: 1,
  nothing_happened: 2,
  lost_or_reverted: 3,
};

function intentOptions(ctx: FeelingCtx): string[] {
  const id = ctx.chip;
  if (!id || id === 'idea' || id === 'other') return [];
  const custom = ctx.resolveCustomCategory(id);
  if (custom) return custom.intents ?? [];
  if (feelingReplacesIntents(ctx)) return [];
  const list = (ctx.locale.step2.intents as Record<string, string[] | undefined>)[id] ?? [];
  return list.slice(0, -1).slice(0, 4);
}

/** "What happened?" shows when the picked type has no quick picks of its own, never for an Idea. */
export function feelingShown(ctx: FeelingCtx): boolean {
  return ctx.config.feelingStep !== false && ctx.chip !== 'idea' && intentOptions(ctx).length === 0;
}

/** The Bug quick pick an answer implies, in the reporter's language; undefined when none does. */
export function intentFromFeeling(ctx: FeelingCtx, feeling: MushiReportFeeling | null): string | undefined {
  const index = feeling && feelingReplacesIntents(ctx) ? BUG_INTENT_FOR_FEELING[feeling] : undefined;
  return index === undefined ? undefined : ctx.locale.step2.intents.bug[index];
}

/**
 * The host's own report types, in first-seen order (the first definition of an id wins, as
 * resolveCustomCategory's `find` does). The built-in types are no longer offered as tiles: Mushi
 * Mushi works them out (owner's console audit, 2026-12-16). An idea has its own link.
 */
function hostTypeIds(config: WidgetRenderCtx['config']): string[] {
  const seen = new Set<string>(['idea']);
  const ids: string[] = [];
  for (const { id } of config.categories ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** A "What happened?" answer in the reporter's words: the host's label, else the locale's. */
export function feelingLabel(ctx: Pick<WidgetRenderCtx, 'config' | 'locale'>, id: MushiReportFeeling): string {
  const step = ctx.config.feelingStep;
  const copy = ctx.locale.panel.feeling ?? en.panel.feeling!;
  const labels: Partial<Record<MushiReportFeeling, string>> = (typeof step === 'object' && step?.labels) || {};
  // A host label from untyped config may not be a string: fall back, never throw in render.
  const custom: unknown = labels[id];
  return (typeof custom === 'string' && custom.trim()) || copy.choices[id] || en.panel.feeling!.choices[id];
}

/**
 * The widget's first guess at the type when the reporter picked none; the classifier writes the
 * final category. Not knowing what to do is confusion; every other answer says something broke.
 */
export function categoryFromFeeling(feeling: MushiReportFeeling | null): MushiReportCategory {
  if (!feeling) return 'other';
  return feeling === 'dont_know_what_to_do' ? 'confusing' : 'bug';
}

/** What is enough to send, in the reporter's language. */
export function needSomethingWords(locale: WidgetRenderCtx['locale']): string {
  return locale.panel.needSomething ?? en.panel.needSomething!;
}

/**
 * The optional "What happened?" choices (ADR 0131): one roving radio group
 * under a visible question. Skippable: Send never waits on it, and a second
 * tap clears the pick. Not shown for an Idea, which is not a breakdown, nor
 * for a type that has its own quick picks (see feelingShown).
 */
function renderFeeling(ctx: WidgetRenderCtx): string {
  if (!feelingShown(ctx)) return '';
  const copy = ctx.locale.panel.feeling ?? en.panel.feeling!;
  const radios = MUSHI_REPORT_FEELINGS.map((id, i) => {
    const on = ctx.feeling === id;
    const tab = on || (!ctx.feeling && i === 0) ? '0' : '-1';
    const label = feelingLabel(ctx, id);
    return `<button type="button" class="mushi-chip mushi-chip-sm" role="radio" aria-checked="${on}" tabindex="${tab}" data-action="feeling" data-value="${id}">${esc(label)}</button>`;
  }).join('');
  return `<div class="mushi-feeling" data-role="feeling-step"><p class="mushi-note" id="mushi-feeling-q">${esc(copy.question)}</p><div class="mushi-chips" role="radiogroup" aria-labelledby="mushi-feeling-q">${radios}</div></div>`;
}

/**
 * The report screen in the reporter's order (owner's console audit, 2026-12-16; ADR 0141, superseding ADR 0070):
 *   ① what were you trying to do (one line, optional),
 *   ② what happened (the breakdown choices),
 *   ③ anything else, in their words (optional).
 * Mushi Mushi works out the kind of report from these; the type tiles no longer lead. A host's own
 * types still show, after the words, and an idea is one link away.
 */
function reportView(ctx: WidgetRenderCtx): ViewRegions {
  const t = ctx.locale;
  const p = t.panel;
  const s3 = t.step3;
  const extra = hostTypeIds(ctx.config);
  // Only a host's own types are offered as tiles, after the words; the built-in ones are derived.
  const tiles = extra.map((id, i) => tile(ctx, id, i, extra.includes(ctx.chip ?? '') ? ctx.chip : null)).join('');
  const hostTypes = extra.length ? `<div class="mushi-tiles mushi-tiles-host" role="radiogroup" aria-label="${esc(p.typeQuestion ?? p.title)}">${tiles}</div>` : '';
  const ideaLink = ctx.config.featureRequestCard !== false
    ? `<p class="mushi-note">${btn('chip', esc(ctx.chip === 'idea' ? (p.problemInstead ?? en.panel.problemInstead!) : (p.ideaInstead ?? en.panel.ideaInstead!)), 'mushi-link-btn', `data-category="idea" aria-pressed="${ctx.chip === 'idea'}"`)}</p>`
    : '';
  const trying = ctx.chip === 'idea'
    ? ''
    : `<input class="mushi-input mushi-trying" type="text" data-role="trying" maxlength="200" placeholder="${esc(p.trying ?? en.panel.trying!)}" aria-label="${esc(p.trying ?? en.panel.trying!)}" />`;
  const intents = intentOptions(ctx);
  const intentRow = intents.length
    ? `<div class="mushi-chips mushi-intents" role="radiogroup" aria-label="${esc(chipLabel(ctx, ctx.chip!))}">${intents
        .map((it, i) => `<button type="button" class="mushi-chip mushi-chip-sm" role="radio" aria-checked="${ctx.intent === it}" tabindex="${ctx.intent === it || (!ctx.intent && i === 0) ? '0' : '-1'}" data-action="intent" data-intent="${esc(it)}">${esc(it)}</button>`)
        .join('')}</div>`
    : '';

  const shotLabel = ctx.screenshotCapturing ? s3.screenshotCapturing : ctx.screenshotError ? s3.screenshotRetry : s3.screenshotButton;
  const elLabel = ctx.elementCapturing ? s3.elementCapturing : ctx.elementError ? s3.elementFailed : ctx.elementSelected ? s3.elementSelected : p.pointAt;
  const spin = '<span class="mushi-spinner" aria-hidden="true"></span>';
  // Attachments are icon tools (camera, crosshair) with the label as tooltip
  // and accessible name; an attached screenshot becomes its own thumbnail.
  const tool = (action: string, glyph: string, label: string, cls: string, busy: boolean, badge: boolean) =>
    btn(action, `${busy ? spin : glyph}${badge ? `<span class="mushi-tool-badge" aria-hidden="true">${icon('check')}</span>` : ''}`, `mushi-tool${cls}`, `${busy ? ' disabled' : ''} aria-label="${esc(label)}" title="${esc(label)}"`);
  const shotTools = `${ctx.callbacks.onScreenshotAnnotateRequest ? tool('annotate-screenshot', icon('pencil'), p.markUp, '', false, false) : ''}${ctx.allowScreenshotRemove ? tool('remove-screenshot', icon('close'), p.remove, '', false, false) : ''}`;
  const shot = ctx.screenshotAttached && ctx.screenshotPreview
    ? `<figure class="mushi-screenshot-preview${ctx.previewOpen ? ' open' : ''}"><button type="button" class="mushi-thumb" data-action="toggle-preview" aria-expanded="${ctx.previewOpen}" title="${esc(ctx.screenshotHint ?? s3.screenshotAttached)}"><img src="${esc(ctx.screenshotPreview)}" alt="${esc(s3.screenshotPreviewAlt)}" /><span class="mushi-tool-badge" aria-hidden="true">${icon('check')}</span></button><figcaption><span class="mushi-shot-tools">${shotTools}</span>${ctx.screenshotHint ? `<span class="mushi-screenshot-hint${ctx.previewOpen || ctx.screenshotReview ? '' : ' mushi-sr'}">${esc(ctx.screenshotHint)}</span>` : ''}<span class="mushi-sr">${esc(s3.screenshotAttached)}</span></figcaption></figure><div class="mushi-annotate-host" data-role="annotate-host"></div>`
    : ctx.screenshotAvailable
      ? tool('screenshot', icon('camera'), shotLabel, ctx.screenshotError ? ' error' : '', ctx.screenshotCapturing, false)
      : '';
  const element = ctx.elementAvailable
    ? tool('element', icon('crosshair'), elLabel, `${ctx.elementSelected ? ' active' : ''}${ctx.elementError ? ' error' : ''}`, ctx.elementCapturing, ctx.elementSelected)
    : '';
  const reason = ctx.screenshotError && ctx.screenshotErrorReason
    ? `<p class="mushi-note mushi-error-inline" role="status" data-role="screenshot-reason">${esc(s3.screenshotErrors[ctx.screenshotErrorReason])}${ctx.callbacks.onScreenshotShareTabRequest ? ` ${btn('screenshot-share-tab', esc(s3.screenshotShareTab), 'mushi-link-btn')}` : ''}</p>`
    : '';
  const reviewing = ctx.screenshotReview && ctx.screenshotAttached && !!ctx.screenshotPreview;
  const review = reviewing
    ? `<p class="mushi-note mushi-screenshot-review" role="status" data-role="screenshot-review">${esc(s3.screenshotReview)}</p>`
    : '';
  const notSent = ctx.submitNotSent
    ? `<p class="mushi-note mushi-error-inline" data-role="not-sent">${esc(ctx.submitNotSent === 'throttled' ? s3.notSentThrottled : ctx.submitNotSent === 'not_saved' ? s3.notSentNotSaved : s3.notSentBlocked)}</p>`
    : '';
  const who = ctx.identifiedUser?.name ?? ctx.identifiedUser?.email;
  const privacyShort = p.privacyShort ?? p.privacy;
  // Footer: one 🔒 line (the full sentence is its tooltip and screen-reader
  // text) beside Send. Send is never disabled for length: the meter says why.
  const privacy = `<span class="mushi-privacy" title="${esc(p.privacy)}">${icon('lock')}<span class="mushi-privacy-text" aria-hidden="true">${esc(privacyShort)}${who ? ` · ${esc(who)}` : ''}</span><span class="mushi-sr">${esc(p.privacy)}${who ? ` ${esc(who)}` : ''}</span></span>`;
  // At the review, Send says what it will do and the other choice takes the 🔒 line's place.
  const without = reviewing && ctx.allowScreenshotRemove && s3.sendWithoutScreenshot
    ? btn('submit-text', esc(s3.sendWithoutScreenshot), 'mushi-btn')
    : '';
  const send = (reviewing && s3.sendWithScreenshot) || p.send;
  return {
    header: renderHeader(ctx, ctx.config.expandedTitle || p.title),
    lead: `${trying}${renderFeeling(ctx)}${intentRow}<textarea class="mushi-textarea" data-role="description" rows="3" maxlength="${DESCRIPTION_MAX_LENGTH}" placeholder="${esc(promptFor(ctx))}" aria-label="${esc(promptFor(ctx))}" aria-describedby="mushi-hint"></textarea>`,
    meter: renderMeter(ctx),
    body: `${review}<div class="mushi-attachments">${shot}${element}</div>${reason}${hostTypes}${ideaLink}${notSent}${ctx.launcherDismissible ? `<p class="mushi-note">${btn('hide-launcher', esc(t.widget.hideLauncher ?? en.widget.hideLauncher!), 'mushi-link-btn')}</p>` : ''}`,
    footer: `${without || privacy}<button type="button" class="mushi-submit" data-action="submit" data-ready="${ctx.canSend}" aria-disabled="${ctx.submitting}"${ctx.submitting ? ' aria-busy="true"' : ''}>${esc(ctx.submitting ? t.widget.submitting : send)}${ctx.submitting ? '' : icon('send')}</button>`,
  };
}

/** "Questions? {email}" as a mailto link — the report itself never goes by email. */
function betaContact(ctx: WidgetRenderCtx): string {
  const email = ctx.config.betaMode?.contactEmail?.trim();
  if (!email || !/^[^\s@<>"]+@[^\s@<>"]+$/.test(email)) return '';
  const link = `<a class="mushi-link-btn" href="mailto:${esc(encodeURIComponent(email).replace(/%40/g, '@'))}">${esc(email)}</a>`;
  return `<p class="mushi-note mushi-beta-contact">${esc(ctx.locale.flows.betaStrip.contactHint).replace(esc('{email}'), link)}</p>`;
}

/** Who will see the report (beta mode receipt). Truthful: it goes to the developer's queue. */
function betaReceipt(ctx: WidgetRenderCtx): string {
  const beta = ctx.config.betaMode;
  if (!beta?.enabled) return '';
  const strip = ctx.locale.flows.betaStrip;
  const sees = beta.appName ? strip.teamSees.replace('{appName}', beta.appName) : strip.teamSeesGeneric;
  return `<div class="mushi-beta-receipt"><p class="mushi-note">${esc(sees)}</p>${betaContact(ctx)}</div>`;
}

/** "What's new" changelog row (beta mode). */
function renderBetaChangelog(ctx: WidgetRenderCtx): string {
  const latest = ctx.config.betaMode?.changelogItems?.[0];
  if (!latest) return '';
  const whatsNew = esc(ctx.locale.flows.changelog.whatsNew.replace('{version}', latest.version));
  return `<details class="mushi-changelog"><summary>${latest.date ? `${whatsNew} · ${esc(latest.date)}` : whatsNew}</summary><ul>${latest.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></details>`;
}

function renderBetaStrip(ctx: WidgetRenderCtx): string {
  const beta = ctx.config.betaMode!;
  const strip = ctx.locale.flows.betaStrip;
  const appName = esc(beta.appName ?? 'This app');
  const message = beta.message ? esc(beta.message) : esc(strip.defaultMessage).replace('{appName}', appName);
  const perks = beta.perks ?? [];
  return `<div class="mushi-beta-strip mushi-beta-pop" id="mushi-beta-pop" role="note" aria-label="${esc(strip.ariaLabel)}"><p>${message}</p>${betaContact(ctx)}${perks.length ? `<ul class="mushi-beta-perks">${perks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${renderBetaChangelog(ctx)}</div>`;
}

// ─── Receipt (§1.1 Success) ───────────────────────────────────────

function submitFailureLabel(ctx: WidgetRenderCtx): string | null {
  const s = ctx.locale.flows.success;
  switch (ctx.lastSubmitFailureKind) {
    case 'rate_limited': return s.rateLimited;
    case 'quota': return s.quotaBlocked;
    case 'permanent': return s.permanentFailed;
    case 'retrying':
    case 'key_rejected': return s.retrying;
  }
  return ctx.lastSubmitQueuedOffline ? s.queuedOffline : null;
}

function receipt(ctx: WidgetRenderCtx): string {
  const s = ctx.locale.flows.success;
  const kind = ctx.lastSubmitFailureKind;
  const noPicture = ctx.lastSubmitScreenshotDropped ? `<p class="mushi-note mushi-warn">${esc(s.screenshotDropped)}</p>` : '';
  if (submitFailureLabel(ctx)) {
    const hint = kind === 'rate_limited' ? s.rateLimitedHint
      : kind === 'quota' ? s.quotaBlockedHint
      : kind === 'key_rejected' ? s.keyRejectedHint
      : kind === 'permanent' ? s.permanentFailedHint
      : kind === 'retrying' ? s.retryingHint
      : s.queuedHint;
    return `<p class="mushi-note mushi-success-receipt mushi-warn" role="status">${esc(hint)}</p>${noPicture}`;
  }
  // Sent before the last person on this device signed in again: the replies open once they do.
  const sla = ctx.callbacks.isReporterConfirmed?.() === false
    ? esc(s.signInToFollow || 'Sent. Sign in to follow its progress.')
    : esc((ctx.config.responseSlaLabel ?? '').trim() || s.slaDefault);
  if (!ctx.lastReportId) {
    return `<div class="mushi-success-receipt" role="status"><p class="mushi-success-sla">${icon('clock')}<span>${sla}</span></p><p class="mushi-note"><span class="mushi-spinner" aria-hidden="true"></span> ${esc(s.delivering)}</p></div>`;
  }
  const id = esc(ctx.lastReportId);
  const dashboard = (ctx.config.dashboardUrl ?? '').replace(/\/$/, '');
  return `<div class="mushi-success-receipt" role="status"><p class="mushi-success-sla">${icon('clock')}<span>${sla}</span></p><p class="mushi-note">${esc(s.receipt)} <button type="button" class="mushi-success-receipt-id" data-action="copy-report-id" data-copy-id="${id}" aria-label="Copy report id ${id}">#${esc(ctx.lastReportId.slice(0, 8))}</button>${dashboard ? ` · <a class="mushi-link-btn" href="${esc(`${dashboard}/reports/${encodeURIComponent(ctx.lastReportId)}`)}" target="_blank" rel="noopener noreferrer">${esc(s.trackOnMushi)} ↗</a>` : ''}</p>${noPicture}</div>`;
}

/**
 * The success mark (ADR 0070): a ring that draws itself, then a check and
 * "Got it" once the server confirmed the report (until then, the ring only).
 */
function successMark(ctx: WidgetRenderCtx): string {
  const got = Boolean(ctx.lastReportId);
  const check = got ? '<path class="mushi-success-check" d="M31 51l13 13 26-27"/>' : '';
  const title = got ? `<p class="mushi-success-title">${esc(ctx.locale.panel.delivered ?? 'Got it')}</p>` : '';
  return `<div class="mushi-success-stamp" aria-hidden="true"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44"/>${check}</svg></div>${title}`;
}

function skeleton(label: string, rows = 3): string {
  return `<div class="mushi-skeleton" role="status" aria-label="${esc(label)}">${'<span></span>'.repeat(rows)}</div>`;
}

function successView(ctx: WidgetRenderCtx): ViewRegions {
  const s = ctx.locale.flows.success;
  const stamp = ctx.submittedAt ?? new Date();
  const failure = submitFailureLabel(ctx);
  // In-widget tracking needs a server id and the reporter inbox.
  const canTrack = !failure && ctx.lastReportId && ctx.callbacks.onReporterReportsRequest;
  return {
    header: renderHeader(ctx, failure ?? ctx.rc.ui.sent),
    lead: '',
    body: `<div class="mushi-success">${failure ? '' : successMark(ctx)}<time class="mushi-success-meta" datetime="${stamp.toISOString()}">${esc(formatReceiptTime(stamp, ctx.config.locale === 'auto' ? undefined : ctx.config.locale))}</time>${receipt(ctx)}${failure ? '' : betaReceipt(ctx) + (ctx.views?.renderOptIns(ctx) ?? '')}${ctx.rewardsState ? renderSuccessRewards(ctx) : ''}</div>`,
    footer: `${canTrack ? btn('track-report', esc(s.trackReport), 'mushi-btn') : '<span></span>'}${btn('done', esc(s.done), 'mushi-submit')}`,
  };
}

/** Points earned + tier progress on the receipt. A report that earns nothing has no points line. */
function renderSuccessRewards(ctx: WidgetRenderCtx): string {
  const { tier, nextTier, totalPoints, pointsForReport } = ctx.rewardsState!;
  const projected = totalPoints + pointsForReport;
  let pct = 100;
  let next = '';
  if (nextTier) {
    const base = tier?.pointsThreshold ?? 0;
    const ceiling = nextTier.pointsThreshold;
    pct = ceiling > base ? Math.round(Math.min(1, (projected - base) / (ceiling - base)) * 100) : 100;
    const remaining = Math.max(0, ceiling - projected);
    next = remaining > 0 ? `${remaining.toLocaleString()} pts to ${esc(nextTier.displayName)}` : `🎉 ${esc(nextTier.displayName)}`;
  }
  if (!nextTier && pointsForReport <= 0) return '';
  return `<div class="mushi-success-rewards">${pointsForReport > 0 ? `<div class="mushi-success-pts-award">+${pointsForReport} pts</div>` : ''}${nextTier ? `<div class="mushi-tier-bar-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(nextTier.displayName)}"><div class="mushi-tier-bar-fill" style="--mushi-tier-pct:${pct / 100}"></div></div><p class="mushi-note">${next}</p>` : ''}</div>`;
}

/** Reporter copy for a locale code; exported so the class resolves it once per locale change. */
export function resolveReporterCopy(lang: string): ReporterCopy {
  return reporterCopy(lang);
}
