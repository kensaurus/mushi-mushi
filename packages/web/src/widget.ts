import type {
  MushiReporterUpdates,
  MushiCustomCategory,
  MushiCrossAppReport,
  MushiLeaderboardEntry,
  MushiReportCategory,
  MushiReportFeeling,
  MushiReporterComment,
  MushiReporterReport,
  MushiTesterReputation,
  MushiWidgetConfig,
} from '@mushi-mushi/core';
import { isPlausibleReporterEmail, reporterToastMessage, reporterToastReportId, type ReporterCopy } from '@mushi-mushi/core/reporter-ui';
import { getLocale, type MushiLocale } from './i18n';
import { LOCALE_ADDED } from './i18n/added';
import type * as Views from './widget-views';
import { getWidgetStyles } from './styles';
import { TYPE_ICON_IDS } from './widget-icons';
import { contrastingInk, safeCssColor } from './build-widget-theme';
import { readPageFaviconHref, isMushiReportFeeling, MUSHI_COPY, MUSHI_GEOMETRY } from '@mushi-mushi/core';
import { FEATURE_REQUEST_INTENT, REPORTER_READ_DEADLINE_MS, bindFaviconFallbacks, isNotSentOutcome, isSubmitShortcut, loadAssistantSession, saveAssistantSession, clearAssistantSession, readLauncherDismissed, routeMatches, withDeadline, writeLauncherDismissed } from './widget-helpers';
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

// Re-exported so existing `from './widget'` import sites and the package barrel
// keep resolving these public contracts unchanged after the helper split.
export type { WidgetCallbacks, WidgetRewardsState, WidgetSubmitOutcome } from './widget-helpers';
import { categoryFromFeeling, feelingLabel, feelingShown, intentFromFeeling, LAZY_STEPS, needSomethingWords, renderBrandFooter, renderKit, renderOutdatedBanner, renderView, resolveReporterCopy } from './widget-render';
import type { FeelingCtx, WidgetRenderCtx } from './widget-render';

/** Heuristic: hedging / capability-limit answers should offer a report escape. */
function looksUnsureAssistantAnswer(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /i('m| am) not sure|i don't know|not sure|cannot help|can't help|unable to|don't have enough|outside (my|of) (scope|knowledge)|file a (bug )?report|報告/.test(
      lower
    ) || /わかりません|分かりません|不明|報告して/.test(text)
  );
}

type ViewsModule = typeof Views;
let viewsModule: ViewsModule | null = null;
let viewsLoading: Promise<ViewsModule> | null = null;

/**
 * Your reports, the opt-ins and the overflow views live in an on-demand chunk
 * (dist/chunks/widget-views-*.js): loaded the first time one is needed, once
 * per page, shared by every widget instance.
 */
function loadViews(): Promise<ViewsModule> {
  viewsLoading ??= import('./widget-views').then((m) => {
    m.initViews(renderKit);
    viewsModule = m;
    return m;
  });
  return viewsLoading;
}

/** Panel regions, in DOM order. `lead` + `body` share the scroll container. */
const REGIONS = ['notice', 'header', 'lead', 'meter', 'body', 'footer', 'brand'] as const;
type Region = (typeof REGIONS)[number];

/** Form fields whose value, focus and caret survive a region patch. */
const FIELDS = ['trying', 'description', 'reporter-reply', 'optin-email'] as const;
const BUILTIN: readonly string[] = ['bug', 'slow', 'visual', 'confusing', 'other'];
const FOCUSABLE = 'button:not([disabled]),textarea:not([disabled]),input:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';

export class MushiWidget {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  /** Re-inject styles when OS light/dark flips while theme=auto|inherit. */
  private colorSchemeMq: MediaQueryList | null = null;
  private onColorSchemeChange: (() => void) | null = null;
  private config: Required<MushiWidgetConfig>;
  private callbacks: WidgetCallbacks;
  private locale: MushiLocale;
  private rc: ReporterCopy;
  private lang = 'en';
  private isOpen = false;
  /** Bumped on every open, so work started in one panel never finishes in the next. */
  private openCount = 0;
  private step: WidgetStep = 'report';

  // ─── Persistent DOM (built once; regions are patched, never rebuilt) ───
  private readonly styleEl: HTMLStyleElement;
  private styleKey = '';
  /** Theme fixes the widget made, for `diagnose()`. */
  private themeWarnings: string[] = [];
  private readonly panel: HTMLDivElement;
  private readonly scroller: HTMLDivElement;
  private readonly regionEls = {} as Record<Region, HTMLElement>;
  private regionHtml: Partial<Record<Region, string>> = {};
  private readonly live: HTMLDivElement;
  private renderedStep: WidgetStep | null = null;
  private triggerEl: HTMLButtonElement | null = null;
  private triggerKey = '';
  private bannerEl: HTMLElement | null = null;
  private bannerKey = '';
  private toastEl: HTMLElement | null = null;
  /** Element focused before open; focus returns here on close (APG dialog). */
  private opener: HTMLElement | null = null;

  // ─── Report screen ─────────────────────────────────────────────
  /** Selected type chip: built-in id, `idea`, a custom category id, or null (none picked). */
  private chip: string | null = null;
  private intent: string | null = null;
  /** The optional "What happened?" choice (ADR 0131); null = skipped. */
  private feeling: MushiReportFeeling | null = null;
  /** Header overflow menu. */
  private showMoreNav = false;
  /** Send was pressed below the minimum; the meter stays red until the text is long enough. */
  private lengthNudge = false;
  /** Shake the meter on the next render only (not on every later keystroke). */
  private nudgeShake = false;
  /** The header BETA chip's disclosure (ADR 0070). */
  private betaOpen = false;
  /** A pointer tap picked a type: move focus to the textarea after the patch. */
  private focusDescriptionNext = false;
  private screenshotAttached = false;
  private screenshotCapturing = false;
  private screenshotError = false;
  /** Why the last capture failed; drives the actionable hint under the tools. */
  private screenshotErrorReason: ScreenshotErrorReason | null = null;
  /** The reporter asked for (or marked up) the screenshot — an auto-capture on open doesn't count as saying something. */
  private screenshotByUser = false;
  private previewOpen = false;
  /** Send just captured the screenshot: it stays open for review until a second Send. */
  private screenshotReview = false;
  private allowScreenshotRemove = true;
  /** Unusable tools are hidden — a button whose handler no-ops reads as a bug. */
  private screenshotAvailable = true;
  private elementAvailable = true;
  /** Field values survive region patches and are the source of truth for validation. */
  private drafts: Record<string, string> = {};
  /** Data URL of the attached screenshot, rendered as a visible preview. */
  private screenshotPreview: string | null = null;
  private elementSelected = false;
  private elementCapturing = false;
  private elementError = false;
  private focusBeforeHide: string | null = null;
  private submitting = false;
  /** Hint element injected outside the shadow DOM during element selection. */
  private selectorHint: HTMLDivElement | null = null;
  private triggerVisible = true;
  private triggerShrunk = false;
  /** The on-demand views did not load; asked again on Try again or the next open. */
  private viewsFailed = false;
  private triggerHiddenByScroll = false;
  private sdkFreshness: { latest: string | null; current: string; deprecated: boolean; message?: string | null } | null = null;
  /** Brand-footer ref (SDK sets it once hashed) + once-per-instance impression latch. */
  private brandRef: string | null = null;
  private brandImpressionSent = false;

  // ─── Your reports ──────────────────────────────────────────────
  private reporterReports: MushiReporterReport[] = [];
  private featureBoard: Array<Record<string, unknown>> = [];
  private reporterComments: MushiReporterComment[] = [];
  /** Server timeline for the open report, when the host SDK can fetch it. */
  private timeline: WidgetTimelineEvent[] | null = null;
  private pendingReplies: PendingReply[] = [];
  private replySeq = 0;
  private selectedReportId: string | null = null;
  /** One flag per surface: a reply never blanks the thread it was posted from. */
  private listLoading = false;
  private threadLoading = false;
  private actionPending = false;
  private reporterError: string | null = null;
  private threadError: string | null = null;
  private actionError: string | null = null;
  /** Reporter channels the host enabled and the server has configured (§4.1). */
  private channels = { email: false, push: false, emailPrefill: '' };
  private emailOptInOpen = false;
  private emailState: 'idle' | 'saving' | 'saved' | 'invalid' | 'error' = 'idle';
  private pushState: 'idle' | 'asking' | 'on' | 'error' = 'idle';

  private attachedLaunchers: Array<() => void> = [];
  private smartHideCleanup: (() => void) | null = null;
  private smartHideTimer: ReturnType<typeof setTimeout> | null = null;
  /** Captured at submit so the receipt time doesn't drift while it is on screen. */
  private submittedAt: Date | null = null;
  /** Pending success-state timer, cleared by destroy(). */
  private successTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Set on pointerdown inside the panel. A background patch that lands
   * between pointerdown and click replaces the button under the pointer and
   * the browser drops the click. render() defers while this is set (bounded,
   * so a lost pointerup can't freeze the panel).
   */
  private pointerDownAt: number | null = null;
  private renderDeferred = false;
  private readonly onPointerRelease = (): void => {
    this.pointerDownAt = null;
    if (!this.renderDeferred) return;
    this.renderDeferred = false;
    // After the click dispatches (it follows pointerup in the same task).
    setTimeout(() => this.render(), 0);
  };
  private rewardsState: WidgetRewardsState | null = null;
  private leaderboardEntries: Array<{
    display_name: string;
    tier_name: string | null;
    total_points: number;
    points_30d: number;
  }> | null = null;
  private leaderboardLoading = false;
  /** Server-confirmed id for the just-submitted report (receipt + Track it). */
  private lastReportId: string | null = null;
  private lastSubmitQueuedOffline = false;
  private lastSubmitFailureKind: WidgetSubmitOutcome['failureKind'];
  private lastSubmitScreenshotDropped = false;
  /** The last submit never left the device; the report step says why. */
  private submitNotSent: NotSentKind | null = null;
  /** Whether the user has clicked ✕ on the header banner this session. */
  private bannerDismissed = false;
  private bannerResizeObserver: ResizeObserver | null = null;
  /** Persisted FAB position when draggable is enabled. */
  private fabPos: { x: number; y: number } | null = null;
  /** Storage key `fabPos` was loaded for. */
  private fabPosKey = '';
  private draggableSet = false;
  /** px from the viewport bottom that clears fixed host bars. */
  private barClearance = 0;
  private clampedForClearance = 0;
  private tuckCleanup: (() => void) | null = null;
  private tuckTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeFrame: number | null = null;
  private lateMeasureTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onViewportResize = (): void => {
    if (this.resizeFrame !== null) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = null;
      this.barClearance = this.measureFixedBars();
      this.render();
    });
  };
  private launcherDismissed = readLauncherDismissed();
  /** Cleanup fn for visualViewport keyboard listener. */
  private vvCleanup: (() => void) | null = null;
  /** Host-app user identity from `identify()` — shown as "Reporting as <name>". */
  private identifiedUser: { name?: string; email?: string } | null = null;
  /** Mushi tester session JWT — set after in-widget sign-in or by mushi.ts. */
  private testerJwt: string | null = null;
  private testerInfo: { id: string; public_handle: string | null; display_name: string | null } | null = null;
  private crossAppReports: MushiCrossAppReport[] | null = null;
  private crossAppLoading = false;
  private globalLeaderboard: MushiLeaderboardEntry[] | null = null;
  private globalLeaderboardLoading = false;
  private testerReputation: MushiTesterReputation | null = null;

  // ─── Assistant ───────────────────────────────────────────────────
  private assistantTurns: AssistantTurn[] = [];
  private assistantThreadId: string | null = null;
  private assistantSending = false;
  private assistantError: string | null = null;

  constructor(config: MushiWidgetConfig = {}, callbacks: WidgetCallbacks) {
    this.config = {
      position: config.position ?? 'bottom-right',
      anchor: config.anchor ?? {},
      theme: config.theme ?? 'auto',
      // Falsy-OR (NOT `??`) on purpose: `triggerText: ''` would render a
      // labelless, glyphless trigger. Treat '' like omitted.
      triggerText: config.triggerText || '🐛',
      expandedTitle: config.expandedTitle ?? '',
      mode: config.mode ?? 'conversational',
      locale: config.locale ?? 'auto',
      zIndex: config.zIndex ?? 99999,
      trigger: config.trigger ?? 'auto',
      bannerConfig: config.bannerConfig ?? {},
      attachToSelector: config.attachToSelector ?? '',
      inset: config.inset ?? {},
      respectSafeArea: config.respectSafeArea ?? true,
      hideOnSelector: config.hideOnSelector ?? '',
      hideOnRoutes: config.hideOnRoutes ?? [],
      environments: config.environments ?? {},
      smartHide: config.smartHide ?? false,
      draggable: config.draggable ?? false,
      mobileTrigger: config.mobileTrigger ?? (placesLauncher(config) ? 'auto' : 'edge-tab'),
      avoidFixedBars: config.avoidFixedBars ?? true,
      tuckOnScroll: config.tuckOnScroll ?? true,
      dismissible: config.dismissible ?? true,
      brandFooter: config.brandFooter ?? false,
      outdatedBanner: config.outdatedBanner ?? 'auto',
      screenshotSensitiveHint: config.screenshotSensitiveHint ?? true,
      betaMode: config.betaMode ?? {},
      // Deprecated and ignored (no minimum length since the owner's console audit, 2026-12-16).
      minDescriptionLength: config.minDescriptionLength ?? 0,
      dashboardUrl: config.dashboardUrl ?? '',
      responseSlaLabel: config.responseSlaLabel ?? '',
      featureRequestCard: config.featureRequestCard ?? true,
      // Empty = the localized "Idea" chip label.
      featureRequestLabel: config.featureRequestLabel ?? '',
      featureRequestDescription: config.featureRequestDescription ?? '',
      feelingStep: config.feelingStep ?? true,
      avoidSelectors: config.avoidSelectors ?? [],
      categories: config.categories ?? [],
      accent: config.accent ?? '',
      accentText: config.accentText ?? '',
    };
    this.callbacks = callbacks;
    this.draggableSet = config.draggable !== undefined;
    this.locale = getLocale(this.config.locale === 'auto' ? undefined : this.config.locale);
    this.rc = this.resolveCopy();

    // Same-tab Ask transcript resume (sessionStorage only — no login gate).
    const saved = loadAssistantSession();
    if (saved?.turns.length) {
      this.assistantTurns = saved.turns;
      this.assistantThreadId = saved.threadId;
    }

    this.host = document.createElement('div');
    this.host.id = 'mushi-mushi-widget';
    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.styleEl = document.createElement('style');
    this.panel = document.createElement('div');
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-labelledby', 'mushi-title');
    this.scroller = document.createElement('div');
    this.scroller.className = 'mushi-scroll';
    for (const r of REGIONS) {
      const el = document.createElement('div');
      el.className = `mushi-${r}`;
      el.dataset.region = r;
      this.regionEls[r] = el;
    }
    // The meter has its own region so typing re-renders it alone, never the
    // textarea in `lead` (an IME composition would break mid-word).
    this.scroller.append(this.regionEls.lead, this.regionEls.meter, this.regionEls.body);
    this.live = document.createElement('div');
    this.live.className = 'mushi-sr';
    this.live.setAttribute('role', 'status');
    this.live.setAttribute('aria-live', 'polite');
    this.panel.append(this.regionEls.notice, this.regionEls.header, this.scroller, this.regionEls.footer, this.regionEls.brand, this.live);
    this.shadow.append(this.styleEl, this.panel);
    this.bindPanelEvents();
    window.addEventListener(LOCALE_ADDED, this.onLocaleAdded);
  }

  /** A language file came after the widget: draw everything again in it, an open toast too. */
  private onLocaleAdded = (): void => {
    this.triggerKey = this.bannerKey = '';
    this.updateConfig();
    this.toastAgain?.();
  };
  private toastAgain: (() => void) | null = null;

  /** Locale code for core's reporter copy; 'auto' resolves through the browser. */
  private resolveCopy(): ReporterCopy {
    const tag = this.config.locale === 'auto'
      ? (typeof navigator !== 'undefined' ? navigator.language ?? '' : '')
      : this.config.locale;
    this.lang = (tag || 'en').split(/[-_]/)[0].toLowerCase();
    return resolveReporterCopy(this.lang);
  }

  mount(): void {
    if (this.host.isConnected) return;
    this.syncHostChromeState();
    document.body.appendChild(this.host);
    window.addEventListener('pointerup', this.onPointerRelease, true);
    window.addEventListener('pointercancel', this.onPointerRelease, true);
    this.syncAttachedLaunchers();
    this.syncSmartHide();
    this.syncScrollTuck();
    this.bindColorSchemeListener();
    window.addEventListener('resize', this.onViewportResize);
    window.visualViewport?.addEventListener('resize', this.onViewportResize);
    this.render();
    // Host bars often mount late (hydration): measure now and once settled.
    this.onViewportResize();
    this.lateMeasureTimer = setTimeout(() => {
      this.lateMeasureTimer = null;
      this.onViewportResize();
    }, 1200);
  }

  getIsMounted(): boolean {
    return this.host.isConnected;
  }

  /**
   * Mushi's own screenshot of the app (capture-mode.ts): the widget stays
   * hidden and never opens, so the report sheet is never in the picture.
   */
  private captureMode = false;

  setCaptureMode(on: boolean): void {
    this.captureMode = on;
    if (on) {
      this.host.style.setProperty('display', 'none', 'important');
      if (this.isOpen) this.close();
    } else {
      this.host.style.removeProperty('display');
    }
  }

  updateConfig(config: MushiWidgetConfig = {}): void {
    // Detect a meaningful banner change from the async runtime/dashboard config
    // so a banner the user dismissed earlier comes back when the operator
    // turns it back on or pushes new copy.
    const prevTrigger = this.config.trigger;
    const prevBannerConfig = JSON.stringify(this.config.bannerConfig ?? null);
    const defined = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined)) as MushiWidgetConfig;
    this.config = {
      ...this.config,
      ...defined,
      ...(config.triggerText !== undefined ? { triggerText: config.triggerText || '🐛' } : {}),
    } as Required<MushiWidgetConfig>;
    this.locale = getLocale(this.config.locale === 'auto' ? undefined : this.config.locale);
    this.rc = this.resolveCopy();
    const triggerBecameBanner = this.config.trigger === 'banner' && prevTrigger !== 'banner';
    const bannerConfigChanged = JSON.stringify(this.config.bannerConfig ?? null) !== prevBannerConfig;
    if (triggerBecameBanner || bannerConfigChanged) {
      this.bannerDismissed = false;
    }
    if (config.draggable !== undefined) this.draggableSet = true;
    if (this.host.isConnected) this.syncHostChromeState();
    this.syncAttachedLaunchers();
    this.syncSmartHide();
    if (this.host.isConnected) this.syncScrollTuck();
    this.render();
  }

  // ─── Custom category helpers ──────────────────────────────────────────────

  /** Find a custom category entry by id. Returns undefined for built-in ids. */
  private resolveCustomCategory(id: string): MushiCustomCategory | undefined {
    return this.config.categories?.find((c) => c.id === id);
  }

  // ─── Open / close ─────────────────────────────────────────────────────────

  open(options?: { category?: MushiReportCategory | string; featureRequest?: boolean }): void {
    if (this.isOpen || this.captureMode) return;
    this.rememberOpener();
    this.isOpen = true;
    this.viewsFailed = false;
    this.openCount++;
    this.freshForm();
    this.focusBeforeHide = null;
    this.submittedAt = null;
    this.removeSelectorHint();
    this.lastReportId = null;
    this.lastSubmitQueuedOffline = false;
    this.lastSubmitFailureKind = undefined;
    this.lastSubmitScreenshotDropped = false;
    this.emailOptInOpen = false;
    this.emailState = 'idle';
    this.betaOpen = false;
    this.step = 'report';
    const cat = options?.category;
    const custom = cat ? this.resolveCustomCategory(cat) : undefined;
    // 'other' is a tile now (ADR 0070), so it preselects like the rest.
    this.chip = options?.featureRequest ? 'idea' : custom ? cat! : cat && BUILTIN.includes(cat) ? cat : null;
    this.removeToast();
    this.barClearance = this.measureFixedBars();
    this.render();
    this.callbacks.onOpen();
    this.restoreDraft();
  }

  /** What they typed before a reload comes back: into an empty form, never over newer words. */
  restoreDraft(): void {
    const opening = this.openCount;
    const empty = () => this.isOpen && this.step === 'report' && !this.submitting && !this.drafts.trying && !this.drafts.description;
    // Also asked with the form closed: that is when another person's words go.
    void this.callbacks.draft?.read().then((words) => {
      if (!words || opening !== this.openCount || !empty()) return;
      for (const role of ['trying', 'description'] as const) {
        const box = this.panel.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`);
        this.drafts[role] = words[role] ?? '';
        if (box) box.value = this.drafts[role];
      }
      this.render();
    });
  }

  private keepDraft(): void {
    // An idea carries what stood in ① inside its words.
    const { trying, description } = this.drafts;
    void this.callbacks.draft?.keep({ trying: this.chip === 'idea' ? '' : trying, description });
  }

  /** An empty form: on opening (what was typed lasts one opening) and after a report that went out. */
  private freshForm(): void {
    this.screenshotAttached = this.screenshotCapturing = this.screenshotError = this.screenshotByUser = this.previewOpen
      = this.screenshotReview = this.elementSelected = this.elementCapturing = this.elementError = this.submitting = this.lengthNudge = false;
    this.screenshotErrorReason = this.screenshotPreview = this.submitNotSent = this.chip = this.intent = this.feeling = null;
    this.drafts = {};
  }

  close(): void {
    if (!this.isOpen) return;
    void this.callbacks.draft?.keep();
    this.isOpen = false;
    this.showMoreNav = false;
    this.betaOpen = false;
    this.render();
    this.restoreOpenerFocus();
    this.callbacks.onClose();
  }

  /** Open the panel directly on the assistant ("Ask") view. */
  openAssistantTab(): void {
    if (!this.callbacks.assistantEnabled) {
      // Never a silent no-op: fall back to the report screen.
      this.open();
      return;
    }
    this.ensureOpen();
    this.step = 'assistant';
    this.assistantError = null;
    this.render();
  }

  private ensureOpen(): void {
    if (this.isOpen || this.captureMode) return;
    this.rememberOpener();
    this.isOpen = true;
    this.viewsFailed = false;
    this.openCount++;
    this.freshForm();
    this.callbacks.onOpen();
  }

  /** Send one assistant turn and re-render as the reply arrives. */
  async sendAssistantMessage(message: string): Promise<void> {
    const text = message.trim();
    if (!text || this.assistantSending || !this.callbacks.onAssistantAsk) return;
    // Above the server's limit: say so and leave the text in the box.
    if (text.length > 2000) {
      this.assistantError = this.locale.assistant.errors.tooLong.replace('{n}', `${text.length}`);
      this.render();
      return;
    }
    this.assistantSending = true;
    this.assistantError = null;
    this.assistantTurns.push({ role: 'user', text });
    this.persistAssistantSession();
    this.render();
    try {
      const reply = await this.callbacks.onAssistantAsk(text, this.assistantThreadId);
      if (reply) {
        if (reply.threadId) this.assistantThreadId = reply.threadId;
        if (reply.kind === 'clarify') {
          this.assistantTurns.push({
            role: 'assistant',
            text: reply.question ?? 'Could you tell me a bit more?',
            ...(reply.options && reply.options.length ? { options: reply.options } : {}),
            offerReport: true,
          });
        } else {
          const answerText = reply.text ?? '…';
          this.assistantTurns.push({
            role: 'assistant',
            text: answerText,
            ...(looksUnsureAssistantAnswer(answerText) ? { offerReport: true } : {}),
          });
        }
        this.persistAssistantSession();
      } else {
        this.assistantError = this.locale.assistant.errors.noResponse;
      }
    } catch (err) {
      this.assistantError =
        (err as { code?: string } | null)?.code === 'ASSISTANT_NEEDS_KEY'
          ? this.locale.assistant.errors.notSetUp
          : this.locale.assistant.errors.generic;
    } finally {
      this.assistantSending = false;
      this.render();
      this.scroller.scrollTop = this.scroller.scrollHeight;
    }
  }

  /** Persist Ask turns for same-tab reload survival (UX only). */
  private persistAssistantSession(): void {
    saveAssistantSession({ turns: this.assistantTurns, threadId: this.assistantThreadId });
  }

  /** Clear Ask transcript (e.g. host reset). Keeps Ask login-free. */
  clearAssistantTranscript(): void {
    this.assistantTurns = [];
    this.assistantThreadId = null;
    this.assistantError = null;
    clearAssistantSession();
    if (this.step === 'assistant') this.render();
  }

  /**
   * Briefly highlight the trigger (a soft pulse) without opening the panel.
   * No-op when the trigger isn't rendered.
   */
  pulseTrigger(): void {
    if (this.isOpen) return;
    const trigger = this.triggerEl;
    if (!trigger) return;
    trigger.classList.add('mushi-trigger-pulse');
    window.setTimeout(() => trigger.classList.remove('mushi-trigger-pulse'), 2400);
  }

  /** The person is looking at "Your reports" or at one of them. */
  showsReports(): boolean {
    return this.isOpen && (this.step === 'reports' || this.step === 'report-detail');
  }

  getIsOpen(): boolean {
    return this.isOpen;
  }

  showTrigger(): void {
    // A visitor's "hide for this visit" outlives this: hosts call show() on routine paths.
    this.triggerVisible = true;
    this.render();
  }

  hideTrigger(): void {
    this.triggerVisible = false;
    this.render();
  }

  setTrigger(trigger: NonNullable<MushiWidgetConfig['trigger']>): void {
    this.updateConfig({ trigger });
  }

  attachTo(selectorOrElement: string | Element, options: MushiWidgetConfig = {}): () => void {
    const elements = typeof selectorOrElement === 'string'
      ? Array.from(document.querySelectorAll(selectorOrElement))
      : [selectorOrElement];
    const cleanups = elements.map((el) => {
      const onClick = (event: Event) => {
        event.preventDefault();
        this.updateConfig(options);
        this.open();
      };
      el.addEventListener('click', onClick);
      return () => el.removeEventListener('click', onClick);
    });
    return () => cleanups.forEach((cleanup) => cleanup());
  }

  setScreenshotAttached(attached: boolean): void {
    this.screenshotAttached = attached;
    // The capture attempt is over either way; success clears a stale error.
    this.screenshotCapturing = false;
    if (attached) {
      this.screenshotError = false;
      this.screenshotErrorReason = null;
    } else {
      this.screenshotPreview = null;
      this.screenshotByUser = false;
      this.previewOpen = false;
      this.screenshotReview = false;
    }
    if (this.isOpen) this.render();
  }

  /** Provide the captured screenshot data URL so the widget can preview it. */
  setScreenshotPreview(dataUrl: string | null): void {
    this.screenshotPreview = dataUrl;
    if (this.isOpen) this.render();
  }

  private resolveScreenshotHint(): string | null {
    // Privacy caption beside the preview: `false` hides it, a string replaces it, else the localized default.
    const v = this.config.screenshotSensitiveHint;
    if (v === false) return null;
    if (typeof v === 'string') return v.trim() ? v : null;
    return this.locale.step3.screenshotSensitiveHint;
  }

  setAllowScreenshotRemove(allow: boolean): void {
    this.allowScreenshotRemove = allow;
    if (this.isOpen) this.render();
  }

  /** Show/hide the attachment tools based on what the SDK can actually do. */
  setCaptureAvailability(availability: { screenshot?: boolean; element?: boolean }): void {
    this.screenshotAvailable = availability.screenshot ?? this.screenshotAvailable;
    this.elementAvailable = availability.element ?? this.elementAvailable;
    if (this.isOpen) this.render();
  }

  setElementSelected(selected: boolean): void {
    this.elementSelected = selected;
    this.elementCapturing = false;
    if (selected) this.elementError = false;
    this.removeSelectorHint();
    if (this.isOpen) this.render();
  }

  /** Surface a failed/cancelled element-selection attempt (mirrors setScreenshotError). */
  setElementError(failed: boolean): void {
    this.elementError = failed;
    this.elementCapturing = false;
    this.removeSelectorHint();
    if (this.isOpen) this.render();
  }

  setScreenshotCapturing(capturing: boolean): void {
    this.screenshotCapturing = capturing;
    this.screenshotError = false;
    this.screenshotErrorReason = null;
    if (this.isOpen) this.render();
  }

  /**
   * Flag (or clear) a failed capture. A call without a reason keeps the more
   * specific one an earlier call recorded for the same attempt.
   */
  setScreenshotError(failed: boolean, reason?: ScreenshotErrorReason): void {
    this.screenshotError = failed;
    this.screenshotErrorReason = failed ? (reason ?? this.screenshotErrorReason ?? 'error') : null;
    this.screenshotCapturing = false;
    if (this.isOpen) this.render();
  }

  setElementCapturing(capturing: boolean): void {
    this.elementCapturing = capturing;
    if (capturing) {
      this.elementError = false;
      this.focusBeforeHide = '[data-action="element"]';
      this.showSelectorHint();
    } else {
      this.removeSelectorHint();
    }
    if (this.isOpen) this.render();
  }

  /** Hide the panel (keep the host) during element selection so page clicks reach the page. */
  hidePanel(): void {
    if (!this.focusBeforeHide) {
      const active = this.shadow.activeElement as HTMLElement | null;
      if (active && this.panel.contains(active)) {
        this.focusBeforeHide = focusKey(active);
      }
    }
    this.panel.style.display = 'none';
  }

  showPanel(): void {
    this.panel.style.display = '';
    const key = this.focusBeforeHide;
    this.focusBeforeHide = null;
    if (this.isOpen && key) {
      const target =
        this.panel.querySelector<HTMLElement>(key) ??
        Array.from(this.panel.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => !el.closest('[hidden]'));
      target?.focus({ preventScroll: true });
    }
  }

  private showSelectorHint(): void {
    this.removeSelectorHint();
    const hint = document.createElement('div');
    hint.id = 'mushi-selector-hint';
    hint.style.cssText = 'position:fixed;bottom:calc(24px + env(safe-area-inset-bottom,0px));left:50%;transform:translateX(-50%);z-index:2147483646;background:rgba(17,17,17,.92);color:#fff;font:12px/1.4 system-ui,sans-serif;padding:14px 16px;border-radius:24px;white-space:nowrap;box-shadow:0 2px 12px rgba(0,0,0,.35)';
    // A finger has no Tab or Esc: say what to tap. The picker cancels on a tap on this hint.
    const { elementCapturing, elementSelectorHint } = this.locale.step3;
    hint.textContent = `${window.matchMedia?.('(pointer: coarse)').matches ? elementCapturing : elementSelectorHint}  ✕`;
    document.body.appendChild(hint);
    this.selectorHint = hint;
  }

  private removeSelectorHint(): void {
    this.selectorHint?.remove();
    this.selectorHint = null;
    // Also remove any orphaned hints from previous sessions.
    document.getElementById('mushi-selector-hint')?.remove();
  }

  setSdkFreshness(info: { latest: string | null; current: string; deprecated: boolean; message?: string | null }): void {
    this.sdkFreshness = info;
    if (this.isOpen) this.render();
  }

  setBrandRef(ref: string | null): void {
    if (this.brandRef === ref) return;
    this.brandRef = ref;
    if (this.isOpen) this.render();
  }

  setRewardsState(state: WidgetRewardsState | null): void {
    this.rewardsState = state;
    if (this.isOpen) this.render();
  }

  setLeaderboard(entries: Array<{ display_name: string; tier_name: string | null; total_points: number; points_30d: number; }> | null, loading = false): void {
    this.leaderboardEntries = entries;
    this.leaderboardLoading = loading;
    if (this.isOpen) this.render();
  }

  /**
   * Which opt-in channels to offer (§4.1). The SDK passes the intersection of
   * the host's `notifications` config and the server's configured channels.
   */
  setReporterChannels(channels: { email?: boolean; push?: boolean; emailPrefill?: string }): void {
    this.channels = { email: Boolean(channels.email), push: Boolean(channels.push), emailPrefill: channels.emailPrefill ?? '' };
    if (this.isOpen) this.render();
  }

  // ── Community public setters (called by mushi.ts after API calls) ──────────

  setIdentifiedUser(user: { name?: string; email?: string } | null): void {
    this.identifiedUser = user;
    if (this.isOpen) this.render();
  }

  /** The person signed out, or another one signed in: nothing of theirs stays in the panel. */
  forgetPerson(): void {
    this.close();
    void this.callbacks.draft?.keep();
    this.closePerson();
    this.lastReportId = null;
    this.pendingReplies = [];
    this.drafts = {};
    this.setScreenshotPreview(null);
  }

  /** Their reports closed (a null identity token): hide what was theirs, keep what is being typed. */
  closePerson(): void {
    this.identifiedUser = this.testerJwt = this.testerInfo = this.crossAppReports = this.testerReputation = null;
    this.rewardsState = this.selectedReportId = this.timeline = null;
    this.reporterReports = [];
    this.reporterComments = [];
    this.clearAssistantTranscript();
    if (this.step === 'account' || this.step === 'cross-app-reports') this.step = 'report';
    if (this.isOpen) this.render();
  }

  setTesterSession(jwt: string | null, info: { id: string; public_handle: string | null; display_name: string | null } | null): void {
    this.testerJwt = jwt;
    this.testerInfo = info;
    if (this.isOpen) this.render();
  }

  setGlobalLeaderboard(entries: MushiLeaderboardEntry[] | null, loading = false): void {
    this.globalLeaderboard = entries;
    this.globalLeaderboardLoading = loading;
    if (this.isOpen) this.render();
  }

  setCrossAppReports(reports: MushiCrossAppReport[] | null, loading = false): void {
    this.crossAppReports = reports;
    this.crossAppLoading = loading;
    if (this.isOpen) this.render();
  }

  setTesterReputation(rep: MushiTesterReputation | null): void {
    this.testerReputation = rep;
    if (this.isOpen) this.render();
  }

  destroy(): void {
    window.removeEventListener(LOCALE_ADDED, this.onLocaleAdded);
    window.removeEventListener('pointerup', this.onPointerRelease, true);
    window.removeEventListener('pointercancel', this.onPointerRelease, true);
    if (this.successTimer !== null) {
      clearTimeout(this.successTimer);
      this.successTimer = null;
    }
    if (this.smartHideTimer !== null) {
      clearTimeout(this.smartHideTimer);
      this.smartHideTimer = null;
    }
    this.unbindColorSchemeListener();
    this.smartHideCleanup?.();
    this.smartHideCleanup = null;
    this.tuckCleanup?.();
    this.tuckCleanup = null;
    window.removeEventListener('resize', this.onViewportResize);
    window.visualViewport?.removeEventListener('resize', this.onViewportResize);
    if (this.resizeFrame !== null) {
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = null;
    }
    if (this.lateMeasureTimer !== null) {
      clearTimeout(this.lateMeasureTimer);
      this.lateMeasureTimer = null;
    }
    this.teardownViewportHandlers();
    this.attachedLaunchers.forEach((cleanup) => cleanup());
    this.attachedLaunchers = [];
    this.removeSelectorHint();
    this.removeToast();
    this.removeBodyNudge();
    this.host.remove();
  }

  /** Live-restyle when OS prefers-color-scheme changes (theme auto/inherit only). */
  private bindColorSchemeListener(): void {
    this.unbindColorSchemeListener();
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const theme = this.config.theme;
    if (theme !== 'auto' && theme !== 'inherit') return;
    this.colorSchemeMq = window.matchMedia('(prefers-color-scheme: dark)');
    this.onColorSchemeChange = () => {
      if (this.host.isConnected) this.render();
    };
    // Some hosts return a MediaQueryList without the EventTarget API — never
    // let live-theme wiring throw on mount.
    if (typeof this.colorSchemeMq.addEventListener === 'function') {
      this.colorSchemeMq.addEventListener('change', this.onColorSchemeChange);
    } else if (typeof this.colorSchemeMq.addListener === 'function') {
      this.colorSchemeMq.addListener(this.onColorSchemeChange);
    }
  }

  private unbindColorSchemeListener(): void {
    if (this.colorSchemeMq && this.onColorSchemeChange) {
      if (typeof this.colorSchemeMq.removeEventListener === 'function') {
        this.colorSchemeMq.removeEventListener('change', this.onColorSchemeChange);
      } else if (typeof this.colorSchemeMq.removeListener === 'function') {
        this.colorSchemeMq.removeListener(this.onColorSchemeChange);
      }
    }
    this.colorSchemeMq = null;
    this.onColorSchemeChange = null;
  }

  /* ── Host chrome contract ────────────────────────────────────────────────
     The host element must never create an invisible full-screen touch blocker.
     We own these inline styles; only the shadow internals opt back into
     pointer events. Idempotent.

     The host must not form a stacking context either. A `position: fixed`
     element always does, and so does any positioned element with a z-index;
     either one ranks every surface inside the shadow root at the host's
     level, so `bannerConfig.zIndex` could never put the banner under the
     host app's own sheets. The host is an absolute 0×0 box with
     `z-index: auto`, and the trigger, panel, toast and banner each carry
     their own z-index, which is then compared directly with the page's. */
  private syncHostChromeState(): void {
    const s = this.host.style;
    s.setProperty('position', 'absolute');
    s.setProperty('top', '0');
    s.setProperty('left', '0');
    s.setProperty('width', '0');
    s.setProperty('height', '0');
    s.setProperty('overflow', 'visible');
    s.setProperty('pointer-events', 'none');
    s.setProperty('z-index', 'auto');
    s.setProperty('margin', '0');
    s.setProperty('padding', '0');
    s.setProperty('border', 'none');
    s.setProperty('background', 'none');
  }

  private isSuppressedByHost(): boolean {
    // True when an element matching `hideOnSelector` is in the host document (invalid selectors are ignored).
    if (!this.config.hideOnSelector || typeof document === 'undefined') return false;
    try {
      return Boolean(document.querySelector(this.config.hideOnSelector));
    } catch {
      return false;
    }
  }

  /** Host-layer health snapshot for `Mushi.diagnose()`. */
  getWidgetDiagnostics(): {
    widgetHostPointerSafe: boolean;
    widgetHostBounds: { width: number; height: number } | null;
    widgetSuppressed: boolean;
    bannerRendered: boolean;
    warnings: string[];
  } {
    const s = this.host.style;
    const widgetHostPointerSafe =
      s.pointerEvents === 'none' &&
      (s.width === '0' || s.width === '0px') &&
      (s.height === '0' || s.height === '0px');
    const widgetHostBounds = this.host.isConnected
      ? { width: this.host.offsetWidth, height: this.host.offsetHeight }
      : null;
    const widgetSuppressed = this.isSuppressedByHost() || this.isRouteHidden() || !this.triggerVisible || this.launcherDismissed;
    const bannerRendered =
      this.config.trigger === 'banner' &&
      !this.bannerDismissed &&
      !this.isSuppressedByHost() &&
      !this.isRouteHidden() &&
      this.triggerVisible;
    return { widgetHostPointerSafe, widgetHostBounds, widgetSuppressed, bannerRendered, warnings: [...this.themeWarnings] };
  }

  private syncAttachedLaunchers(): void {
    this.attachedLaunchers.forEach((cleanup) => cleanup());
    this.attachedLaunchers = [];
    if (this.config.trigger !== 'attach' || !this.config.attachToSelector) return;
    if (typeof document === 'undefined') return;
    this.attachedLaunchers.push(this.attachTo(this.config.attachToSelector));
  }

  private syncSmartHide(): void {
    this.smartHideCleanup?.();
    this.smartHideCleanup = null;
    this.triggerShrunk = false;
    this.triggerHiddenByScroll = false;
    if (!this.config.smartHide || typeof window === 'undefined') return;

    const smart = this.config.smartHide === true
      ? { onMobile: 'edge-tab' as const, onScroll: 'shrink' as const, onIdleMs: 900 }
      : this.config.smartHide;
    if (!smart.onScroll) return;

    const onScroll = () => {
      if (smart.onScroll === 'hide') this.triggerHiddenByScroll = true;
      else this.triggerShrunk = true;
      this.render();
      if (this.smartHideTimer !== null) clearTimeout(this.smartHideTimer);
      this.smartHideTimer = setTimeout(() => {
        this.triggerHiddenByScroll = false;
        this.triggerShrunk = false;
        this.render();
      }, smart.onIdleMs ?? 900);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    this.smartHideCleanup = () => window.removeEventListener('scroll', onScroll);
  }

  private syncScrollTuck(): void {
    // Tuck the launcher while anything scrolls (capture: inner scrollers count). A class toggle, not a rebuild, so focus and drag survive.
    this.tuckCleanup?.();
    this.tuckCleanup = null;
    const smart = this.config.smartHide;
    const legacyScroll = smart === true || (typeof smart === 'object' && Boolean(smart.onScroll));
    if (!this.config.tuckOnScroll || legacyScroll || typeof document === 'undefined') return;
    const IDLE_MS = 700;
    const onScroll = () => {
      const t = this.triggerEl;
      if (!t || this.isOpen || this.shadow.activeElement === t || t.classList.contains('dragging')) return;
      t.classList.add('tucked');
      if (this.tuckTimer !== null) clearTimeout(this.tuckTimer);
      this.tuckTimer = setTimeout(() => {
        this.tuckTimer = null;
        this.triggerEl?.classList.remove('tucked');
        const next = this.measureFixedBars();
        if (next !== this.barClearance) {
          this.barClearance = next;
          this.render();
        }
      }, IDLE_MS);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    this.tuckCleanup = () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      if (this.tuckTimer !== null) clearTimeout(this.tuckTimer);
      this.tuckTimer = null;
    };
  }

  private measureFixedBars(): number {
    // px that clears a bar docked at the viewport bottom, + 8px: a short fixed/sticky
    // element, or a flow child of a fixed full-height shell. Scroller content never counts.
    // A fixed bar may also float above the edge (a dock with the phone's own strip under it)
    // when it is wider than a button and reaches the corner our notice takes (380px + gutter).
    if (!this.config.avoidFixedBars || typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return 0;
    const H = window.innerHeight;
    const W = window.innerWidth;
    if (!H || !W) return 0;
    const left = this.config.position.endsWith('left');
    const isBar = (r: DOMRect) => r.height > 0 && r.height <= H * 0.4 && r.top < H && r.bottom >= H - 4 && r.bottom <= H + 4;
    const floats = (r: DOMRect) =>
      r.height > 0 && r.height <= H * 0.4 && r.bottom <= H && r.bottom >= H - 74 && r.width >= 160 && (left ? r.left < 404 : r.right > W - 404);
    let barTop = H;
    // Up the edge in steps smaller than a bar.
    for (const [x, y] of [left ? 24 : W - 24, W / 2].flatMap((x) => [2, 26, 50, 74].map((up) => [x, H - up] as const))) {
      // Our own (the widget, the rewards question and badge) never push each other.
      const hit = document.elementsFromPoint(x, y).find((el) => !el.getAttribute('id')?.startsWith('mushi-') && !this.host.contains(el));
      let flowBar: DOMRect | null = null;
      for (let el: Element | null = hit ?? null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.position === 'fixed' || cs.position === 'sticky') {
          const bar = isBar(r) || (cs.position === 'fixed' && floats(r)) ? r : flowBar;
          if (bar) barTop = Math.min(barTop, bar.top);
          break;
        }
        if (/(auto|scroll)/.test(cs.overflowY)) flowBar = null;
        else if (isBar(r)) flowBar = r;
      }
    }
    return barTop < H ? Math.ceil(H - barTop + 8) : 0;
  }

  private dismissLauncherForSession(): void {
    this.launcherDismissed = true;
    writeLauncherDismissed();
    this.close();
  }

  private shouldRenderTrigger(): boolean {
    if (!this.triggerVisible) return false;
    if (this.launcherDismissed) return false;
    if (this.triggerHiddenByScroll) return false;
    if (
      this.config.trigger === 'manual' ||
      this.config.trigger === 'hidden' ||
      this.config.trigger === 'attach' ||
      this.config.trigger === 'banner'
    ) {
      return false;
    }
    if (this.isMobileSmartHidden()) return false;
    if (this.isRouteHidden()) return false;
    if (this.isSuppressedByHost()) return false;
    const action = this.config.environments[this.detectEnvironment()];
    return action !== 'never' && action !== 'manual';
  }

  /** Height of the banner in px — used as a fallback before first layout. */
  private static readonly BANNER_HEIGHT = 36;

  /** CSS property applied to documentElement so host-app content doesn't slide under the banner. */
  private static readonly BODY_NUDGE_PROP = '--mushi-banner-offset';

  private applyBodyNudge(position: 'top' | 'bottom', heightPx = MushiWidget.BANNER_HEIGHT): void {
    const h = `${heightPx}px`;
    document.documentElement.style.setProperty(MushiWidget.BODY_NUDGE_PROP, h);
    if (position === 'top') {
      if (document.body.dataset.mushiBannerNudged === 'top') {
        document.body.style.paddingTop = h;
      } else if (!document.body.style.paddingTop) {
        document.body.style.paddingTop = h;
        document.body.dataset.mushiBannerNudged = 'top';
      }
    } else {
      if (document.body.dataset.mushiBannerNudged === 'bottom') {
        document.body.style.paddingBottom = h;
      } else if (!document.body.style.paddingBottom) {
        document.body.style.paddingBottom = h;
        document.body.dataset.mushiBannerNudged = 'bottom';
      }
    }
  }

  private trackBannerHeight(banner: HTMLElement, position: 'top' | 'bottom'): void {
    // Track the real banner height (safe-area insets, wrapped text) into --mushi-banner-offset.
    const update = () => {
      const h = banner.getBoundingClientRect().height;
      if (h > 0) this.applyBodyNudge(position, h);
    };
    requestAnimationFrame(update);
    if (typeof ResizeObserver !== 'undefined') {
      this.bannerResizeObserver = new ResizeObserver(update);
      this.bannerResizeObserver.observe(banner);
    }
  }

  private removeBodyNudge(): void {
    this.bannerResizeObserver?.disconnect();
    this.bannerResizeObserver = null;
    document.documentElement.style.removeProperty(MushiWidget.BODY_NUDGE_PROP);
    const nudged = document.body.dataset.mushiBannerNudged;
    if (nudged === 'top') {
      document.body.style.paddingTop = '';
      delete document.body.dataset.mushiBannerNudged;
    } else if (nudged === 'bottom') {
      document.body.style.paddingBottom = '';
      delete document.body.dataset.mushiBannerNudged;
    }
  }

  /** Rebuild the banner only when something it shows changed. */
  private syncBanner(): void {
    const key = JSON.stringify([
      this.config.trigger, this.bannerDismissed, this.triggerVisible, this.isRouteHidden(),
      this.isSuppressedByHost(), this.config.bannerConfig, this.config.zIndex, this.lang,
    ]);
    if (key === this.bannerKey && (this.bannerEl?.isConnected ?? true)) return;
    this.bannerKey = key;
    this.bannerEl?.remove();
    this.bannerEl = null;
    this.bannerResizeObserver?.disconnect();
    this.bannerResizeObserver = null;
    this.renderBanner();
  }

  private renderBanner(): void {
    if (this.config.trigger !== 'banner') return;
    // Clear the nudge on every suppression path so hide() / route rules never
    // leave the host page with permanent padding.
    if (this.bannerDismissed || !this.triggerVisible || this.isRouteHidden() || this.isSuppressedByHost()) {
      this.removeBodyNudge();
      return;
    }

    const bc = this.config.bannerConfig ?? {};
    // `subtle` is the default (Plan 018 §1.4); `brand` and `neon` stay opt-in.
    const variant  = bc.variant  ?? 'subtle';
    const position = bc.position ?? 'top';
    const message  = bc.message?.trim() ?? '';
    const richLayout = message.length > 0;
    const bugLabel = bc.bugCta   ?? '🐛 Report a bug';
    const showFeat = bc.featureCta !== false;
    const featLabel = bc.featureCtaLabel ?? 'Request feature';
    const myReports = `📬 ${this.locale.panel.yourReports}`;
    const zIdx = bc.zIndex ?? (this.config.zIndex ?? 99999) - 1;

    const banner = document.createElement('div');
    banner.className = `mushi-banner ${variant} ${position}${richLayout ? ' mushi-banner--rich' : ''}`;
    banner.style.setProperty('--mushi-banner-z', String(zIdx));
    banner.setAttribute('role', 'banner');

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'mushi-banner-dismiss';
    dismissBtn.textContent = '✕';
    dismissBtn.setAttribute('aria-label', 'Dismiss feedback banner');
    dismissBtn.addEventListener('click', () => {
      this.bannerDismissed = true;
      this.removeBodyNudge();
      this.render();
    });

    if (richLayout) {
      const body = document.createElement('div');
      body.className = 'mushi-banner-body';
      const labelText = bc.label === false ? null : (bc.label ?? MUSHI_COPY.bannerLabel);
      if (labelText) {
        const pill = document.createElement('span');
        pill.className = 'mushi-banner-pill';
        pill.textContent = labelText;
        body.appendChild(pill);
      }
      const msg = document.createElement('span');
      msg.className = 'mushi-banner-message';
      msg.textContent = message;
      body.appendChild(msg);
      banner.appendChild(body);

      const nav = document.createElement('nav');
      nav.className = 'mushi-banner-actions';
      nav.setAttribute('aria-label', 'Feedback banner actions');

      // `extra` marks secondary actions hidden on narrow viewports so the
      // primary bug CTA + dismiss always stay reachable on phones.
      const appendDivider = (extra = false) => {
        const sep = document.createElement('span');
        sep.className = `mushi-banner-divider${extra ? ' mushi-banner-extra' : ''}`;
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '|';
        nav.appendChild(sep);
      };
      const appendAction = (label: string, onClick: () => void, extra = false) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `mushi-banner-link${extra ? ' mushi-banner-extra' : ''}`;
        btn.textContent = label;
        btn.addEventListener('click', onClick);
        nav.appendChild(btn);
      };

      appendAction(bugLabel, () => this.open({ category: 'bug' }));
      if (showFeat) {
        appendDivider(true);
        appendAction(featLabel, () => this.open({ featureRequest: true }), true);
      }
      for (const link of bc.links ?? []) {
        const linkLabel = link.label?.trim();
        if (!linkLabel) continue;
        // Only http(s) and same-origin paths render as anchors: a `javascript:`
        // href here would be stored XSS in every embedding site.
        const href = link.href && (/^https?:\/\//i.test(link.href) || link.href.startsWith('/'))
          ? link.href
          : undefined;
        appendDivider(true);
        if (href) {
          const anchor = document.createElement('a');
          anchor.className = 'mushi-banner-link mushi-banner-extra';
          anchor.href = href;
          anchor.textContent = linkLabel;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          nav.appendChild(anchor);
        } else {
          appendAction(linkLabel, () => {
            if (link.featureRequest) this.open({ featureRequest: true });
            else this.open();
          }, true);
        }
      }
      appendDivider(true);
      appendAction(myReports, () => this.openReporter(), true);
      banner.appendChild(nav);
      // Dismiss sits outside the actions <nav> so overflow can't clip it.
      banner.appendChild(dismissBtn);
    } else {
      const bugBtn = document.createElement('button');
      bugBtn.className = 'mushi-banner-btn';
      bugBtn.textContent = bugLabel;
      bugBtn.addEventListener('click', () => this.open({ category: 'bug' }));
      banner.appendChild(bugBtn);

      if (showFeat) {
        const featBtn = document.createElement('button');
        featBtn.className = 'mushi-banner-btn';
        featBtn.textContent = featLabel;
        featBtn.addEventListener('click', () => this.open({ featureRequest: true }));
        banner.appendChild(featBtn);
      }

      const myReportsBtn = document.createElement('button');
      myReportsBtn.className = 'mushi-banner-my-reports';
      myReportsBtn.textContent = myReports;
      myReportsBtn.addEventListener('click', () => this.openReporter());
      banner.appendChild(myReportsBtn);
      banner.appendChild(dismissBtn);
    }

    this.shadow.insertBefore(banner, this.panel);
    this.bannerEl = banner;
    // Nudge with the fallback height on the first paint, then re-measure.
    this.applyBodyNudge(position);
    this.trackBannerHeight(banner, position);
  }

  private effectiveTrigger(): NonNullable<MushiWidgetConfig['trigger']> {
    if (typeof window === 'undefined') return this.config.trigger;
    if (this.config.smartHide) {
      const smart = this.config.smartHide === true
        ? { onMobile: 'edge-tab' as const }
        : this.config.smartHide;
      if (window.matchMedia('(max-width: 768px)').matches && smart.onMobile === 'edge-tab') {
        return 'edge-tab';
      }
    }
    // Phones: the 52px FAB covers content; the tab draws 22px.
    if (
      this.config.trigger === 'auto' &&
      this.config.mobileTrigger === 'edge-tab' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 768px)')?.matches
    ) {
      return 'edge-tab';
    }
    return this.config.trigger;
  }

  private isMobileSmartHidden(): boolean {
    if (!this.config.smartHide || typeof window === 'undefined') return false;
    const smart = this.config.smartHide === true ? { onMobile: 'edge-tab' as const } : this.config.smartHide;
    return window.matchMedia('(max-width: 768px)').matches && smart.onMobile === 'hide';
  }

  private detectEnvironment(): 'production' | 'staging' | 'development' {
    const host = typeof location !== 'undefined' ? location.hostname : '';
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return 'development';
    if (/\b(staging|stage|preview|dev)\b/i.test(host)) return 'staging';
    return 'production';
  }

  private isRouteHidden(): boolean {
    if (!this.config.hideOnRoutes.length || typeof location === 'undefined') return false;
    return this.config.hideOnRoutes.some((route) => routeMatches(location.pathname, route));
  }

  private getTheme(): 'light' | 'dark' {
    const t = this.config.theme;
    if (t === 'light' || t === 'dark') return t;
    if (t === 'inherit') {
      const root = document.documentElement;
      const colorScheme = root.getAttribute('data-color-scheme') ||
        root.getAttribute('data-theme') ||
        root.getAttribute('color-scheme') || '';
      if (/dark/i.test(colorScheme)) return 'dark';
      if (/light/i.test(colorScheme)) return 'light';
      if (root.classList.contains('dark')) return 'dark';
      if (root.classList.contains('light')) return 'light';
      try {
        const bg = getComputedStyle(root).backgroundColor;
        const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) {
          const L = 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3];
          return L < 128 ? 'dark' : 'light';
        }
      } catch { /* ignore */ }
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')?.matches) {
      return 'dark';
    }
    return 'light';
  }

  /** Any CSS colour → [r, g, b] (null if unparseable); oklch/lab read back via color-mix. */
  private probeRgb(color: string): [number, number, number] | null {
    const s = this.host.style;
    const prev = s.color;
    let rgb: [number, number, number] | null = null;
    for (const c of [color, `color-mix(in srgb,${color},${color})`]) {
      s.color = '';
      s.color = c;
      // Empty = rejected (computed would be the inherited colour).
      const m = s.color && (this.host.isConnected ? getComputedStyle(this.host).color : s.color)
        .match(/(rgba?\(|srgb )([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/);
      if (m) {
        const k = m[1] === 'srgb ' ? 255 : 1;
        rgb = [+m[2] * k, +m[3] * k, +m[4] * k];
        break;
      }
    }
    s.color = prev;
    return rgb;
  }

  /** A host `--mushi-*` colour (inherited from :root too), or ''. */
  private hostColorVar(name: string): string {
    return safeCssColor(this.hostCssVar(name));
  }

  private resolveAccent(dark: boolean): { accent: string; accentFg: string; lockFg?: boolean } {
    // Accent (Plan 018 §1.4, first wins): host `--mushi-accent` → `widget.accent`
    // → <html> `accent-color` → theme-color meta (these two need 3:1 on the
    // panel) → ink. The accent is never changed; text on it under 3:1 becomes
    // black/white (`lockFg` beats `--mushi-accent-fg`) with a warning.
    this.themeWarnings = [];
    let accent = this.hostColorVar('--mushi-accent') || safeCssColor(this.config.accent ?? '');
    const candidates: string[] = [];
    if (!accent && typeof document !== 'undefined') {
      try {
        const ac = getComputedStyle(document.documentElement).getPropertyValue('accent-color').trim();
        if (ac && ac !== 'auto') candidates.push(ac);
      } catch { /* detached / no layout */ }
      candidates.push(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')?.trim() ?? '');
    }
    const bg: [number, number, number] = dark ? [18, 18, 18] : [255, 255, 255];
    for (const c of candidates) {
      if (accent) break;
      const safe = safeCssColor(c);
      const rgb = safe ? this.probeRgb(safe) : null;
      if (rgb && contrastingInk(rgb, bg).ratio >= 3) accent = safe;
    }
    if (!accent) return { accent: '', accentFg: '' };
    const rgb = this.probeRgb(accent);
    const wanted = this.hostColorVar('--mushi-accent-fg') || safeCssColor(this.config.accentText ?? '');
    const auto = rgb ? contrastingInk(rgb).ink : '';
    const fgRgb = rgb && wanted ? this.probeRgb(wanted) : null;
    const ratio = fgRgb ? contrastingInk(rgb!, fgRgb).ratio : 3;
    if (ratio >= 3) return { accent, accentFg: wanted || auto };
    this.themeWarnings.push(`Accent text ${wanted} is ${ratio.toFixed(1)}:1 on ${accent} (under 3:1); using ${auto}.`);
    return { accent, accentFg: auto, lockFg: true };
  }

  /** Style + banner + trigger. Each rebuilds only when its inputs changed. */
  private syncChrome(): void {
    const theme = this.getTheme();
    const { accent, accentFg, lockFg } = this.resolveAccent(theme === 'dark');
    const styleKey = `${theme}|${accent}|${accentFg}|${lockFg}`;
    if (styleKey !== this.styleKey) {
      this.styleKey = styleKey;
      this.styleEl.textContent = getWidgetStyles(theme, accent, accentFg, lockFg);
      this.themeWarnings.forEach((w) => this.callbacks.onWarning?.(w));
    }
    this.syncBanner();
    this.syncTrigger();
  }

  private syncTrigger(): void {
    const show = this.shouldRenderTrigger();
    const pos = this.config.position;
    const effective = show ? this.effectiveTrigger() : '';
    const key = JSON.stringify([show, effective, pos, this.triggerShrunk, this.config.triggerText, this.config.zIndex, this.config.draggable, this.lang]);
    let rebuilt = false;
    if (key !== this.triggerKey || (show && !this.triggerEl?.isConnected)) {
      this.triggerKey = key;
      this.triggerEl?.remove();
      this.triggerEl = show ? this.buildTrigger(effective) : null;
      rebuilt = true;
    }
    if (this.triggerEl) {
      this.triggerEl.setAttribute('aria-expanded', String(this.isOpen));
      this.applyInsetVars(this.triggerEl);
      // Re-clamp a saved drag offset when the anchor moved.
      if ((rebuilt || this.barClearance !== this.clampedForClearance) && this.fabPos && this.dragOptions(this.triggerEl)) {
        this.restoreFabPos(this.triggerEl);
      }
      this.clampedForClearance = this.barClearance;
    }
    // A bar that mounts late lifts an open toast with the launcher.
    if (this.toastEl) this.placeToast(this.toastEl);
  }

  /**
   * The toast stands above the launcher, or in its place when none is shown. Where the app set
   * that edge itself, the room stays: apps have placed the toast with it in mind.
   */
  private placeToast(toast: HTMLElement): void {
    this.applyInsetVars(toast);
    const { anchor, inset, position } = this.config;
    const edge = position.startsWith('top') ? 'top' : 'bottom';
    const own = anchor && Object.keys(anchor).length > 0 ? anchor[edge] : inset[edge];
    const keep = this.triggerEl || own !== undefined || this.hostCssVar(`--mushi-${edge}`);
    toast.style.setProperty('--_gap', keep ? '' : '0px');
  }

  private buildTrigger(effective: string): HTMLButtonElement {
    const tab = effective === 'edge-tab';
    const words = isTextLabel(this.config.triggerText);
    const trigger = document.createElement('button');
    trigger.className = `mushi-trigger ${this.config.position}${tab ? ' edge-tab' : ''}${words ? ' text' : ''}${this.triggerShrunk ? ' shrunk' : ''}`;
    if (tab) {
      const face = document.createElement('span');
      face.className = 'mushi-trigger-face';
      face.textContent = this.config.triggerText;
      trigger.appendChild(face);
    } else {
      trigger.textContent = this.config.triggerText;
    }
    // Words on the button are its name (WCAG 2.5.3): voice control users say what they see.
    if (!words) trigger.setAttribute('aria-label', this.locale.widget.trigger);
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.style.zIndex = String(this.config.zIndex);
    trigger.addEventListener('click', () => {
      if (this.isOpen) this.close();
      else this.open();
    });
    // Keyboard nudge for a draggable launcher.
    trigger.addEventListener('keydown', (e) => {
      const drag = this.dragOptions(trigger);
      if (!drag) return;
      const STEP = 8;
      const { axis } = drag;
      let dx = 0, dy = 0;
      if (axis !== 'y') {
        if (e.key === 'ArrowLeft') dx = -STEP;
        else if (e.key === 'ArrowRight') dx = STEP;
      }
      if (axis !== 'x') {
        if (e.key === 'ArrowUp') dy = -STEP;
        else if (e.key === 'ArrowDown') dy = STEP;
      }
      if (dx !== 0 || dy !== 0) {
        e.preventDefault();
        const cur = this.fabPos ?? { x: 0, y: 0 };
        this.moveFab(trigger, cur.x + dx, cur.y + dy, 'end');
      }
    });
    if (this.dragOptions(trigger)) this.attachDragHandlers(trigger);
    this.shadow.insertBefore(trigger, this.panel);
    return trigger;
  }

  private restoreFabPos(trigger: HTMLElement): void {
    if (!this.fabPos) return;
    const savedPos = this.fabPos;
    this.fabPos = { x: 0, y: 0 };
    trigger.style.setProperty('--mushi-drag-active', '0');
    this.moveFab(trigger, savedPos.x, savedPos.y, 'restore');
  }

  private dragOptions(trigger: HTMLElement): { axis: 'both' | 'x' | 'y'; persist: boolean; snap: boolean } | null {
    // Drag options, or null when fixed. The tab drags along its edge unless `draggable: false`.
    const tab = trigger.classList.contains('edge-tab');
    const d = this.config.draggable;
    if (!d && (this.draggableSet || !tab)) return null;
    const o = typeof d === 'object' ? d : {};
    return { axis: tab ? 'y' : (o.axis ?? 'both'), persist: o.persist ?? true, snap: !tab && (o.snapToEdge ?? true) };
  }

  // ─── Rendering ─────────────────────────────────────────────────────

  private render(): void {
    if (this.isOpen && this.pointerDownAt !== null && Date.now() - this.pointerDownAt < 2000) {
      // A pointerup released outside the window may never arrive — flush anyway.
      if (!this.renderDeferred) setTimeout(() => { if (this.renderDeferred) this.render(); }, 2000);
      this.renderDeferred = true;
      return;
    }
    this.renderDeferred = false;
    this.syncChrome();
    this.renderPanel();
  }

  private renderPanel(): void {
    const panel = this.panel;
    panel.className = `mushi-panel ${this.config.position}${this.isOpen ? ' open' : ' closed'}${this.lengthNudge && this.step === 'report' ? ' mushi-nudge' : ''}`;
    // The picked built-in type tints the header stripe and intent chips (ADR 0070).
    if (this.step === 'report' && this.chip && TYPE_ICON_IDS.has(this.chip)) panel.dataset.cat = this.chip;
    else delete panel.dataset.cat;
    panel.style.zIndex = String(this.config.zIndex + 1);
    this.applyInsetVars(panel);
    if (!this.isOpen) {
      if (this.renderedStep !== null) {
        for (const r of REGIONS) this.regionEls[r].innerHTML = '';
        this.regionHtml = {};
        this.renderedStep = null;
        this.teardownViewportHandlers();
      }
      return;
    }
    const ctx = this.renderCtx();
    // One try per need: a chunk that cannot load (offline, CSP, an old deploy) shows Try again instead of asking forever.
    if (!viewsModule && !this.viewsFailed && (LAZY_STEPS.has(this.step) || (this.step === 'success' && (this.channels.email || this.channels.push)))) {
      void this.preloadViews().then(() => { if (this.isOpen) this.render(); });
    }
    const view = renderView(ctx);
    this.nudgeShake = false;
    const next: Record<Region, string> = {
      notice: renderOutdatedBanner(ctx),
      header: view.header,
      lead: view.lead,
      meter: view.meter ?? '',
      body: view.body,
      footer: view.footer,
      brand: renderBrandFooter(ctx),
    };
    const viewChanged = this.renderedStep !== this.step;
    const opening = this.renderedStep === null;
    // Snapshot what the reporter is doing before any node goes away; on the way to the receipt the form is done with.
    const active = this.shadow.activeElement as HTMLElement | null;
    const activeKey = active ? focusKey(active) : null;
    if (!viewChanged || this.step !== 'success') this.captureFormDrafts();
    let patched = false;
    for (const r of REGIONS) {
      if (this.regionHtml[r] === next[r]) continue;
      this.regionHtml[r] = next[r];
      this.regionEls[r].innerHTML = next[r];
      patched = true;
    }
    this.renderedStep = this.step;
    if (patched) {
      bindFaviconFallbacks(panel);
      this.restoreFormDrafts();
    }
    if (viewChanged) {
      this.scroller.scrollTop = 0;
      if (!opening) {
        // Cross-fade between surfaces (CSS honours reduced motion).
        panel.classList.remove('mushi-swap');
        void panel.offsetWidth;
        panel.classList.add('mushi-swap');
      }
      this.focusView();
    } else if (this.focusDescriptionNext) {
      panel.querySelector<HTMLElement>('[data-role="description"]')?.focus({ preventScroll: true });
    } else if (active && !active.isConnected && activeKey) {
      // A patch replaced the focused control: put focus on its replacement.
      (panel.querySelector<HTMLElement>(activeKey))?.focus();
    }
    this.focusDescriptionNext = false;
    if (opening) this.attachViewportHandlers(panel);
    if (!this.brandImpressionSent && this.config.brandFooter === true) {
      this.brandImpressionSent = true;
      this.callbacks.onBrandFooterImpression?.();
    }
  }

  private focusView(): void {
    // On a new surface: the report screen's first step (the checked or first
    // type tile; the textarea when a type was preset or text is drafted), else
    // the textarea, else the title, so screen readers announce where they are.
    // ① first on a fresh report screen; the free text once something is written or an idea is picked.
    const firstStep = this.step === 'report' && !this.chip && !(this.drafts.description ?? '').trim()
      ? this.panel.querySelector<HTMLElement>('[data-role="trying"]')
      : null;
    const target = firstStep
      ?? this.panel.querySelector<HTMLElement>('[data-role="description"]')
      ?? this.panel.querySelector<HTMLElement>('#mushi-title');
    if (!target) return;
    if (target.id === 'mushi-title') target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }

  private captureFormDrafts(): void {
    // Snapshot field values + caret from the live DOM before a patch.
    for (const role of FIELDS) {
      const el = this.panel.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[data-role="${role}"]`);
      if (el) this.drafts[role] = el.value;
    }
    const active = this.shadow.activeElement as HTMLTextAreaElement | null;
    const role = active?.dataset?.role;
    if (role && (FIELDS as readonly string[]).includes(role)) {
      this.drafts._focus = role;
      this.drafts._sel = `${active!.selectionStart ?? 0},${active!.selectionEnd ?? 0}`;
    } else {
      delete this.drafts._focus;
    }
  }

  private restoreFormDrafts(): void {
    // Replay values (and focus + caret) into fields a patch just created.
    for (const role of FIELDS) {
      const el = this.panel.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[data-role="${role}"]`);
      const value = this.drafts[role];
      if (!el || !value || el.value === value) continue;
      el.value = value;
      if (this.drafts._focus === role && this.shadow.activeElement !== el) {
        el.focus();
        const [a, b] = (this.drafts._sel ?? '').split(',').map(Number);
        try { el.setSelectionRange(a, b); } catch { /* some inputs reject it */ }
      }
    }
  }

  private computeAvoidTopPx(gap = 8): number | null {
    // Queries `avoidSelectors` and returns a top offset clearing the ones in the
    // top half of the viewport, or null. A bottom tab bar is ignored here: clearing
    // it from the top edge would push the widget off-screen.
    const sels = this.config.avoidSelectors;
    if (!sels?.length) return null;
    const mid = window.innerHeight / 2;
    let maxBottom = 0;
    for (const sel of sels) {
      try {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if ((r.top + r.bottom) / 2 >= mid) continue;
        if (r.bottom > maxBottom && r.width > 0 && r.height > 0) maxBottom = r.bottom;
      } catch { /* invalid selector — skip silently */ }
    }
    return maxBottom > 0 ? Math.ceil(maxBottom) + gap : null;
  }

  private computeAvoidBottomPx(gap = 8): number | null {
    // Bottom offset so a bottom-anchored trigger clears avoided elements in the
    // bottom half of the viewport (tab bars, fixed CTAs). A top header is ignored
    // here: clearing it from the bottom edge would push the widget off-screen.
    const sels = this.config.avoidSelectors;
    if (!sels?.length) return null;
    const mid = window.innerHeight / 2;
    let maxClearance = 0;
    for (const sel of sels) {
      try {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if ((r.top + r.bottom) / 2 <= mid) continue;
        if (r.width > 0 && r.height > 0) {
          const clearance = window.innerHeight - r.top + gap;
          if (clearance > maxClearance) maxClearance = clearance;
        }
      } catch { /* invalid selector — skip silently */ }
    }
    return maxClearance > 0 ? Math.ceil(maxClearance) : null;
  }

  private hostCssVar(name: string): string {
    if (!this.host.isConnected) return '';
    try {
      return getComputedStyle(this.host).getPropertyValue(name).trim();
    } catch {
      return '';
    }
  }

  private applyInsetVars(el: HTMLElement): void {
    const { anchor } = this.config;
    // Rebuilt every render: a bar that went away leaves no stale offset.
    for (const edge of ['top', 'right', 'bottom', 'left'] as const) el.style.removeProperty(`--mushi-${edge}`);
    if (anchor && Object.keys(anchor).length > 0) {
      (['top', 'right', 'bottom', 'left'] as const).forEach((edge) => {
        const value = anchor[edge];
        if (value !== undefined) el.style.setProperty(`--mushi-${edge}`, value);
      });
    } else {
      const { inset } = this.config;
      if (!this.config.respectSafeArea) {
        (['top', 'right', 'bottom', 'left'] as const).forEach((edge) => {
          if (inset[edge] === undefined) el.style.setProperty(`--mushi-${edge}`, '24px');
        });
      }
      (['top', 'right', 'bottom', 'left'] as const).forEach((edge) => {
        const value = inset[edge];
        if (value === undefined) return;
        el.style.setProperty(`--mushi-${edge}`, value === 'auto' ? 'auto' : `${value}px`);
      });
    }
    el.style.setProperty('--mushi-safe-area', this.config.respectSafeArea ? '1' : '0');

    // Measured clearance from avoidSelectors always wins on the anchored edge.
    const isTopAnchored = anchor?.top !== undefined || this.config.position?.startsWith('top');
    const isBottomAnchored = anchor?.bottom !== undefined || this.config.position?.startsWith('bottom') || !this.config.position;
    if (isTopAnchored) {
      const avoidPx = this.computeAvoidTopPx();
      if (avoidPx !== null) el.style.setProperty('--mushi-top', `${avoidPx}px`);
    }
    if (isBottomAnchored) {
      const avoidBottomPx = this.computeAvoidBottomPx();
      if (avoidBottomPx !== null) {
        el.style.setProperty('--mushi-bottom', `${Math.max(avoidBottomPx, this.barClearance)}px`);
      } else if (this.barClearance > 0) {
        // A floor: a host offset that already clears the bar wins.
        const base = el.style.getPropertyValue('--mushi-bottom').trim()
          || this.hostCssVar('--mushi-bottom')
          || `calc(${MUSHI_GEOMETRY.gutter}px + env(safe-area-inset-bottom, 0px))`;
        if (base !== 'auto') el.style.setProperty('--mushi-bottom', `max(${base}, ${this.barClearance}px)`);
      }
    }
  }

  /**
   * Gives an element outside the panel the launcher's corner, offsets and language.
   * With a launcher in that corner, the element goes past it.
   */
  placeByLauncher(el: HTMLElement): void {
    const { anchor, position } = this.config;
    const top = anchor?.top !== undefined || (anchor?.bottom === undefined && position.startsWith('top'));
    const left = anchor?.left !== undefined || (anchor?.right === undefined && position.endsWith('left'));
    el.dataset.corner = `${top ? 'top' : 'bottom'}-${left ? 'left' : 'right'}`;
    el.lang = this.lang;
    this.applyInsetVars(el);
    const t = this.triggerEl;
    if (!t?.isConnected) return;
    const r = t.getBoundingClientRect();
    const H = window.innerHeight;
    // In the other half of the screen (dragged there): the corner is free.
    if (!r.height || (r.top + r.height / 2 < H / 2) !== top) return;
    el.style.setProperty(`--mushi-${top ? 'top' : 'bottom'}`, `${Math.round(top ? r.bottom : H - r.top) + 8}px`);
  }

  // ─── Draggable launcher ─────────────────────────────────────────────────────

  /** Per-site (origin) key; the FAB and the tab measure from different anchors. */
  private fabStorageKey(trigger: HTMLElement): string {
    const id = (this.config as unknown as Record<string, unknown>)['projectId'] ?? '';
    const shape = trigger.classList.contains('edge-tab') ? 'mushi_tab_pos' : 'mushi_fab_pos';
    return `${shape}${id ? `_${id}` : ''}`;
  }

  private moveFab(trigger: HTMLElement, x: number, y: number, phase: 'move' | 'end' | 'restore'): void {
    // Move the launcher to a translated offset (relative to its CSS anchor),
    // clamped inside the safe area and above host bars. `end` snaps and persists.
    // The base position is derived by subtracting the applied drag offset.
    const drag = this.dragOptions(trigger);
    if (!drag) return;
    const { axis } = drag;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const btnW = trigger.offsetWidth || 52;
    const btnH = trigger.offsetHeight || 52;
    const rootStyle = getComputedStyle(document.documentElement);
    const sai = (side: string) => parseInt(rootStyle.getPropertyValue(`--sai-${side}`) || '0') || 0;
    const safeL = sai('left');
    const safeR = sai('right');
    const safeT = sai('top');
    const safeB = sai('bottom');
    const margin = 8;

    const rect = trigger.getBoundingClientRect();
    const baseLeft = rect.left - (this.fabPos?.x ?? 0);
    const baseTop = rect.top - (this.fabPos?.y ?? 0);
    const minX = (safeL + margin) - baseLeft;
    const maxX = (W - safeR - margin - btnW) - baseLeft;
    const minY = (safeT + margin) - baseTop;
    const maxY = (H - Math.max(safeB + margin, this.barClearance) - btnH) - baseTop;
    const newY = axis === 'x' ? 0 : Math.max(minY, Math.min(maxY, y));
    let finalX = axis === 'y' ? 0 : Math.max(minX, Math.min(maxX, x));
    if (phase === 'end' && drag.snap && axis !== 'y') {
      finalX = rect.left + btnW / 2 < W / 2
        ? (safeL + margin) - baseLeft
        : (W - safeR - margin - btnW) - baseLeft;
    }

    this.fabPos = { x: finalX, y: newY };
    trigger.style.setProperty('--mushi-drag-x', `${finalX}px`);
    trigger.style.setProperty('--mushi-drag-y', `${newY}px`);
    trigger.style.setProperty('--mushi-drag-active', '1');

    if (phase === 'end' && drag.persist) {
      try {
        localStorage.setItem(this.fabStorageKey(trigger), JSON.stringify(this.fabPos));
      } catch { /* storage blocked or full: the position lasts for this page */ }
    }
  }

  private loadFabPos(trigger: HTMLElement): void {
    const key = this.fabStorageKey(trigger);
    if (key === this.fabPosKey) return;
    this.fabPosKey = key;
    this.fabPos = null;
    if (!this.dragOptions(trigger)?.persist) return;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') this.fabPos = parsed;
      }
    } catch { /* storage blocked or corrupt: start from the CSS position */ }
  }

  /** Attach Pointer Events-based drag to the trigger element. */
  private attachDragHandlers(trigger: HTMLElement): void {
    this.loadFabPos(trigger);
    let startX = 0, startY = 0;
    let originX = 0, originY = 0;
    let dragging = false;
    let moved = false;
    const DRAG_THRESHOLD = 6;

    trigger.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType !== 'touch') return;
      trigger.setPointerCapture?.(e.pointerId);
      startX = e.clientX;
      startY = e.clientY;
      const cur = this.fabPos ?? { x: 0, y: 0 };
      originX = cur.x;
      originY = cur.y;
      dragging = true;
      moved = false;
    });
    trigger.addEventListener('pointermove', (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        moved = true;
        trigger.classList.remove('tucked');
        trigger.classList.add('dragging');
      }
      if (moved) {
        e.preventDefault();
        this.moveFab(trigger, originX + dx, originY + dy, 'move');
      }
    });
    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      trigger.classList.remove('dragging');
      if (moved) {
        this.moveFab(trigger, originX + e.clientX - startX, originY + e.clientY - startY, 'end');
        // Suppress the click that follows a drag.
        const suppressClick = (ev: Event) => {
          ev.stopImmediatePropagation();
          trigger.removeEventListener('click', suppressClick, { capture: true });
        };
        trigger.addEventListener('click', suppressClick, { capture: true });
      }
      moved = false;
    };
    trigger.addEventListener('pointerup', onPointerUp);
    trigger.addEventListener('pointercancel', onPointerUp);
  }

  // ─── Keyboard / visualViewport ──────────────────────────────────────────────

  private attachViewportHandlers(panel: HTMLElement): void {
    // Lift the panel above the software keyboard. visualViewport says how much of
    // the page is covered; an Android app that draws edge to edge keeps it at full
    // height, and there only Capacitor's Keyboard plugin knows. It sends its events
    // on `window`, the height in CSS px; without the plugin they never come.
    // (In here, not above: a comment above a method ships in the bundle.)
    this.teardownViewportHandlers();
    const vv = window.visualViewport;
    if (!vv) return;
    let last = 0;
    let keyboard = 0;
    // The page with the keyboard down. A lower page means Android already made
    // room, so only the rest of the keyboard covers it. A turned phone starts anew.
    let pageWidth = 0;
    let pageHeight = 0;
    const update = () => {
      const { innerWidth, innerHeight } = window;
      if (innerWidth !== pageWidth || innerHeight > pageHeight) pageHeight = innerHeight;
      pageWidth = innerWidth;
      // Pinch zoom shrinks the visual viewport too, and that is no keyboard: measure it unzoomed.
      const height = vv.height * vv.scale;
      const gap = Math.round(Math.max(
        innerHeight - height - (vv.scale > 1 ? 0 : vv.offsetTop),
        keyboard - (pageHeight - innerHeight),
      ));
      const inset = gap > 50 ? gap : 0;
      panel.style.setProperty('--mushi-keyboard-inset', `${inset}px`);
      const room = Math.min(height, innerHeight - inset);
      // Attributes, not classes: every render rewrites the class list.
      panel.toggleAttribute('data-tight', room < 700 || innerWidth < 361);
      panel.toggleAttribute('data-lift', inset > 0 || room < 500);
      // The keyboard took the room under the field being typed in.
      if (inset > last) this.shadow.activeElement?.scrollIntoView?.({ block: 'nearest' });
      last = inset;
    };
    update();
    vv.addEventListener('resize', update, { passive: true });
    vv.addEventListener('scroll', update, { passive: true });
    const onFocus = () => requestAnimationFrame(update);
    panel.addEventListener('focusin', onFocus);
    const onKeyboard = (e: Event) => {
      // The hide event carries no height.
      keyboard = (e as Event & { keyboardHeight?: number }).keyboardHeight ?? 0;
      update();
    };
    window.addEventListener('keyboardWillShow', onKeyboard);
    window.addEventListener('keyboardWillHide', onKeyboard);
    this.vvCleanup = () => {
      window.removeEventListener('keyboardWillShow', onKeyboard);
      window.removeEventListener('keyboardWillHide', onKeyboard);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      panel.removeEventListener('focusin', onFocus);
    };
  }

  private teardownViewportHandlers(): void {
    this.vvCleanup?.();
    this.vvCleanup = null;
  }

  private canSend(): boolean {
    // Any one thing the reporter said or showed: a line in either box, a "What happened?" answer,
    // a quick pick, a pointed-at element or a screenshot they took. No minimum length (owner's
    // console audit, 2026-12-16); `minDescriptionLength` is ignored.
    return Boolean((this.drafts.description ?? '').trim())
      || (this.chip !== 'idea' && Boolean((this.drafts.trying ?? '').trim()))
      || (this.feeling !== null && feelingShown(this.feelingCtx()))
      || this.intent !== null
      || this.elementSelected
      || (this.screenshotAttached && this.screenshotByUser);
  }

  private feelingCtx(): FeelingCtx {
    // The few fields `feelingShown` reads, without building a render context (which calls `canSend`).
    return { config: this.config, chip: this.chip, locale: this.locale, resolveCustomCategory: (id) => this.resolveCustomCategory(id) };
  }

  private charsNeeded(): number {
    // 0 once `canSend()`, else 1: the meter says what is enough, never a count of characters.
    return this.canSend() ? 0 : 1;
  }

  private noteReady(wasReady: boolean): void {
    // Clears the "say something" nudge the moment Send would go through, and says so once.
    if (wasReady || !this.canSend()) return;
    this.lengthNudge = false;
    this.announce(this.locale.panel.ready ?? 'Ready to send');
  }

  private unreadCount(): number {
    return this.reporterReports.reduce((sum, report) => sum + (report.unread_count ?? 0), 0);
  }

  /** Read-only snapshot + helper closures for the stateless view layer. */
  private renderCtx(): WidgetRenderCtx {
    return {
      config: this.config,
      locale: this.locale,
      rc: this.rc,
      lang: this.lang,
      views: viewsModule,
      viewsFailed: this.viewsFailed,
      step: this.step,
      callbacks: this.callbacks,
      chip: this.chip,
      intent: this.intent,
      feeling: this.feeling,
      draftLength: (this.drafts.description ?? '').length,
      charsNeeded: this.charsNeeded(),
      lengthNudge: this.lengthNudge,
      nudgeShake: this.nudgeShake,
      betaOpen: this.betaOpen,
      launcherDismissible: this.config.dismissible && this.triggerEl !== null,
      canSend: this.canSend(),
      submitting: this.submitting,
      screenshotCapturing: this.screenshotCapturing,
      screenshotAttached: this.screenshotAttached,
      screenshotPreview: this.screenshotPreview,
      previewOpen: this.previewOpen,
      screenshotReview: this.screenshotReview,
      screenshotHint: this.resolveScreenshotHint(),
      screenshotAvailable: this.screenshotAvailable,
      elementAvailable: this.elementAvailable,
      screenshotError: this.screenshotError,
      screenshotErrorReason: this.screenshotErrorReason,
      elementSelected: this.elementSelected,
      elementCapturing: this.elementCapturing,
      elementError: this.elementError,
      allowScreenshotRemove: this.allowScreenshotRemove,
      identifiedUser: this.identifiedUser,
      lastReportId: this.lastReportId,
      submittedAt: this.submittedAt,
      lastSubmitQueuedOffline: this.lastSubmitQueuedOffline,
      lastSubmitFailureKind: this.lastSubmitFailureKind,
      lastSubmitScreenshotDropped: this.lastSubmitScreenshotDropped,
      submitNotSent: this.submitNotSent,
      channels: this.channels,
      emailOptInOpen: this.emailOptInOpen,
      emailState: this.emailState,
      pushState: this.pushState,
      reporterReports: this.reporterReports,
      listLoading: this.listLoading,
      reporterError: this.reporterError,
      selectedReportId: this.selectedReportId,
      reporterComments: this.reporterComments,
      timeline: this.timeline,
      pendingReplies: this.pendingReplies,
      threadLoading: this.threadLoading,
      threadError: this.threadError,
      actionPending: this.actionPending,
      actionError: this.actionError,
      unreadCount: this.unreadCount(),
      showMoreNav: this.showMoreNav,
      pageFaviconHref: readPageFaviconHref(),
      sdkFreshness: this.sdkFreshness,
      brandRef: this.brandRef,
      rewardsState: this.rewardsState,
      testerReputation: this.testerReputation,
      testerInfo: this.testerInfo,
      testerJwt: this.testerJwt,
      globalLeaderboardLoading: this.globalLeaderboardLoading,
      globalLeaderboard: this.globalLeaderboard,
      leaderboardLoading: this.leaderboardLoading,
      leaderboardEntries: this.leaderboardEntries,
      crossAppLoading: this.crossAppLoading,
      crossAppReports: this.crossAppReports,
      featureBoard: this.featureBoard,
      assistantTurns: this.assistantTurns,
      assistantSending: this.assistantSending,
      assistantError: this.assistantError,
      resolveCustomCategory: (id) => this.resolveCustomCategory(id),
    };
  }

  // ─── Events: one delegated listener per type, bound once ──────────

  private bindPanelEvents(): void {
    const panel = this.panel;
    panel.addEventListener('pointerdown', () => { this.pointerDownAt = Date.now(); });
    panel.addEventListener('click', (e) => {
      const target = e.target as Element;
      // The lazily loaded markup editor owns its own controls.
      if (target.closest('[data-role="annotate-host"]')) return;
      const el = target.closest<HTMLElement>('[data-action],[data-report-id],[data-vote-id]');
      if (!el || el.tagName === 'FORM') return;
      if (el.dataset.voteId) { void this.voteFeatureBoard(el.dataset.voteId); return; }
      const action = el.dataset.action;
      if (!action && el.dataset.reportId) { void this.openThread(el.dataset.reportId); return; }
      // detail > 0: a real pointer click (keyboard activation and .click() report 0).
      if (action === 'chip' && e.detail > 0) this.focusDescriptionNext = true;
      if (action) this.handleAction(action, el);
    });
    panel.addEventListener('input', (e) => {
      const el = e.target as HTMLTextAreaElement;
      const role = el.dataset?.role;
      if (!role) return;
      const sendInput = role === 'description' || role === 'trying';
      const wasReady = sendInput && this.canSend();
      this.drafts[role] = el.value;
      if (el.tagName === 'TEXTAREA' && role !== 'description') autoGrow(el);
      if (sendInput) {
        this.noteReady(wasReady);
        this.render();
        this.keepDraft();
      }
    });
    panel.addEventListener('submit', (e) => {
      e.preventDefault();
      // Sending draws the box anew, empty; a message that is not sent stays in it.
      void this.sendAssistantMessage(panel.querySelector<HTMLTextAreaElement>('.mushi-assistant-input')?.value ?? '');
    });
    // A keystroke in the panel is composed, so it would leave the shadow root retargeted to the
    // host <div>: the host app's "is the user typing in a field?" check then fails and its own
    // shortcuts fire (typing "500" switched the page and dropped the "5", 2026-12-06). The panel
    // is a modal dialog, so its keys stay in it. The widget's handler runs first; capture-phase
    // listeners (Point at it's Escape) still see every key.
    panel.addEventListener('keydown', (e) => { this.onKeydown(e); e.stopPropagation(); });
    panel.addEventListener('keypress', (e) => e.stopPropagation());
    panel.addEventListener('keyup', (e) => e.stopPropagation());
  }

  private onKeydown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.showMoreNav) { this.showMoreNav = false; this.render(); return; }
      if (this.betaOpen) {
        this.betaOpen = false;
        this.render();
        this.panel.querySelector<HTMLElement>('[data-action="toggle-beta"]')?.focus();
        return;
      }
      if (this.step === 'report-detail') { this.goBack(); return; }
      this.close();
      return;
    }
    if (isSubmitShortcut(e) || (e.key === 'Enter' && !e.shiftKey && target.classList.contains('mushi-assistant-input'))) {
      if (this.step === 'report') { e.preventDefault(); this.submitReport(); }
      else if (this.step === 'report-detail' && target.dataset.role === 'reporter-reply') { e.preventDefault(); this.submitReporterReply(); }
      else if (this.step === 'assistant') { e.preventDefault(); this.panel.querySelector('form')?.requestSubmit(); }
      return;
    }
    if (e.key === 'Tab') { this.trapTab(e); return; }
    // Roving radiogroup (APG): arrows move focus and the selection together.
    if (target.getAttribute('role') === 'radio' && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
      const radios = Array.from(target.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
      const i = radios.indexOf(target);
      const next = radios[(i + (/Right|Down/.test(e.key) ? 1 : -1) + radios.length) % radios.length];
      if (!next) return;
      e.preventDefault();
      next.click();
      this.panel.querySelector<HTMLElement>(focusKey(next) ?? '')?.focus();
    }
  }

  /** Keep Tab inside the open dialog (APG modal pattern). */
  private trapTab(e: KeyboardEvent): void {
    const items = Array.from(this.panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[hidden]'));
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = this.shadow.activeElement;
    if (e.shiftKey && (active === first || !this.panel.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  private handleAction(action: string, el: HTMLElement): void {
    const value = el.dataset.value ?? '';
    switch (action) {
      case 'close': this.close(); return;
      case 'back': this.goBack(); return;
      case 'brand-footer': this.callbacks.onBrandFooterClick?.(); return;
      case 'hide-launcher': this.dismissLauncherForSession(); return;
      case 'toggle-more-nav': this.showMoreNav = !this.showMoreNav; this.betaOpen = false; this.render(); return;
      case 'toggle-beta': this.betaOpen = !this.betaOpen; this.showMoreNav = false; this.render(); return;
      case 'chip': {
        const id = el.dataset.category ?? '';
        const wasReady = this.canSend();
        // A second tap on the picked chip clears it: the type is optional.
        const wasIdea = this.chip === 'idea';
        this.chip = this.chip === id ? null : id;
        this.intent = null;
        // An idea has no ① box: its text goes in front of the words. It stays in `trying` as well, so that
        // the way back can take it out again. Changed or removed since, it stays as it is, and ① is empty.
        const { trying = '', description = '' } = this.drafts;
        if (trying.trim()) {
          const box = this.panel.querySelector<HTMLTextAreaElement>('[data-role="description"]')!;
          if (this.chip === 'idea') box.value = trying + (description.trim() ? `\n${description}` : '');
          else if (wasIdea) {
            if (`${description}\n`.startsWith(`${trying}\n`)) box.value = description.slice(trying.length + 1);
            else this.drafts.trying = '';
          }
          this.drafts.description = box.value;
        }
        this.noteReady(wasReady);
        this.render();
        return;
      }
      case 'intent': {
        const it = el.dataset.intent ?? null;
        const wasReady = this.canSend();
        this.intent = this.intent === it ? null : it;
        this.noteReady(wasReady);
        this.render();
        return;
      }
      case 'feeling': {
        // Optional: a second tap on the picked choice clears it.
        const f = isMushiReportFeeling(value) ? value : null;
        const wasReady = this.canSend();
        this.feeling = this.feeling === f ? null : f;
        this.noteReady(wasReady);
        this.render();
        return;
      }
      case 'screenshot': this.screenshotByUser = true; this.callbacks.onScreenshotRequest(); return;
      case 'screenshot-share-tab': this.screenshotByUser = true; this.callbacks.onScreenshotShareTabRequest?.(); return;
      case 'remove-screenshot': this.callbacks.onScreenshotRemove?.(); return;
      case 'toggle-preview': this.previewOpen = !this.previewOpen; this.render(); return;
      case 'annotate-screenshot': {
        const host = this.panel.querySelector<HTMLElement>('[data-role="annotate-host"]');
        this.screenshotByUser = true;
        if (host && this.callbacks.onScreenshotAnnotateRequest) void this.callbacks.onScreenshotAnnotateRequest(host);
        return;
      }
      case 'element': this.callbacks.onElementSelectorRequest?.(); return;
      case 'submit': this.submitReport(); return;
      case 'submit-text': this.callbacks.onScreenshotRemove?.(); this.submitReport(); return;
      case 'done': this.close(); return;
      case 'track-report': if (this.lastReportId) void this.openTrackedReport(this.lastReportId); return;
      case 'copy-report-id': copyId(el); return;
      case 'reports': this.showMoreNav = false; void this.loadReporterReports(); return;
      case 'retry-list': void this.loadReporterReports(); return;
      case 'retry-views': this.viewsFailed = false; this.render(); return;
      case 'retry-thread': if (this.selectedReportId) void this.openThread(this.selectedReportId); return;
      case 'reporter-reply': this.submitReporterReply(); return;
      case 'retry-reply': void this.sendPendingReply(Number(value)); return;
      case 'reporter-confirms': void this.submitReporterFeedback('confirms'); return;
      case 'reporter-not-fixed': void this.submitReporterReopen(); return;
      case 'email-optin': this.emailOptInOpen = (el as HTMLInputElement).checked; this.render(); return;
      case 'save-email': void this.saveEmailOptIn(); return;
      case 'notify-me': void this.subscribePush(); return;
      case 'assistant': this.showMoreNav = false; this.openAssistantTab(); return;
      case 'assistant-suggest': void this.sendAssistantMessage(value); return;
      case 'assistant-report': this.step = 'report'; this.render(); return;
      case 'roadmap': this.showMoreNav = false; void this.loadFeatureBoard(); return;
      case 'open-leaderboard':
        this.showMoreNav = false;
        this.step = 'leaderboard';
        this.callbacks.onLeaderboardOpen?.();
        this.callbacks.onGlobalLeaderboardOpen?.();
        this.render();
        return;
      case 'open-account': this.showMoreNav = false; this.step = 'account'; this.render(); return;
      case 'open-cross-app-reports':
        this.step = 'cross-app-reports';
        this.crossAppReports = this.callbacks.onCrossAppReportsOpen ? null : [];
        this.crossAppLoading = Boolean(this.callbacks.onCrossAppReportsOpen);
        this.render();
        this.callbacks.onCrossAppReportsOpen?.();
        return;
      case 'open-global-leaderboard':
        this.step = 'leaderboard';
        this.globalLeaderboard = this.callbacks.onGlobalLeaderboardOpen ? null : [];
        this.globalLeaderboardLoading = Boolean(this.callbacks.onGlobalLeaderboardOpen);
        this.render();
        this.callbacks.onGlobalLeaderboardOpen?.();
        return;
      case 'sign-out-tester':
        this.testerJwt = null;
        this.testerInfo = null;
        this.testerReputation = null;
        this.crossAppReports = null;
        this.step = 'report';
        this.callbacks.onTesterSignOut?.();
        this.render();
        return;
    }
  }

  private goBack(): void {
    const parent: Partial<Record<WidgetStep, WidgetStep>> = {
      'report-detail': 'reports',
      'cross-app-reports': 'account',
    };
    this.step = parent[this.step] ?? 'report';
    if (this.step === 'reports') this.selectedReportId = null;
    this.render();
  }

  // ─── Report submit ─────────────────────────────────────────────────

  private async submitReport(): Promise<void> {
    if (this.submitting) return;
    const live = this.panel.querySelector<HTMLTextAreaElement>('[data-role="description"]');
    if (live) this.drafts.description = live.value;
    if (!this.canSend()) {
      this.lengthNudge = true;
      this.nudgeShake = true;
      this.render();
      this.announce(needSomethingWords(this.locale));
      (this.panel.querySelector<HTMLElement>('[data-role="trying"]')
        ?? this.panel.querySelector<HTMLElement>('[data-role="description"]'))?.focus();
      return;
    }
    // A screenshot taken by this Send (on-report) is shown first, never sent unseen.
    if (this.callbacks.onBeforeSubmit) {
      this.submitting = true;
      this.render();
      const opened = this.openCount;
      let review = false;
      try {
        review = await this.callbacks.onBeforeSubmit();
      } catch {
        review = false;
      }
      // Closed (and maybe reopened) meanwhile: that Send belongs to no report.
      if (opened !== this.openCount) return;
      this.submitting = false;
      if (!this.isOpen || this.step !== 'report') return;
      if (review && this.screenshotAttached && this.screenshotPreview) {
        this.screenshotReview = true;
        this.previewOpen = true;
        this.render();
        this.panel.querySelector('[data-role="screenshot-review"]')?.scrollIntoView?.();
        this.announce(this.locale.step3.screenshotReview);
        return;
      }
    }
    this.screenshotReview = false;
    const chip = this.chip;
    const custom = chip ? this.resolveCustomCategory(chip) : undefined;
    const hostCategories = (this.config.categories?.length ?? 0) > 0;
    const idea = chip === 'idea';
    const ctx = this.renderCtx();
    // Only a "What happened?" answer that is on screen rides along: the step is hidden for an Idea,
    // for a type with its own quick picks, and when the host turned it off.
    const feeling = feelingShown(ctx) ? this.feeling : null;
    const trying = idea ? '' : (this.drafts.trying ?? '').trim();
    const words = (this.drafts.description ?? '').trim();
    // The words never arrive empty: with no free text, the report reads as what they said in ① and ②,
    // and with nothing said, as what they attached (an empty description is refused at ingest).
    const s3 = this.locale.step3;
    const description = words
      || [trying, feeling ? feelingLabel(ctx, feeling) : '', this.intent ?? ''].filter(Boolean).join(' · ')
      || [this.elementSelected ? s3.elementSelected : '', this.screenshotAttached ? s3.screenshotAttached : ''].filter(Boolean).join(' · ');
    // Mushi Mushi works out the type (the classifier writes the final category); the widget's first
    // guess comes from the "What happened?" answer when no type was picked.
    const category: MushiReportCategory = idea
      ? 'other'
      : custom ? (custom.baseCategory ?? 'other')
      : chip ? chip as MushiReportCategory
      : categoryFromFeeling(feeling);
    // A host custom category id is the documented user_category contract;
    // ideas land as 'feature' so they never read as an "other" bug.
    const userCategory = custom ? chip! : idea ? 'feature' : hostCategories && chip ? chip : undefined;
    // ① is the intent: what they were trying to do. A Bug's quick pick is derived from the answer that replaced it.
    const intent = idea ? FEATURE_REQUEST_INTENT : this.intent ?? (trying || intentFromFeeling(ctx, feeling));

    this.submitting = true;
    const at = this.submittedAt = new Date();
    this.lastReportId = null;
    this.lastSubmitQueuedOffline = false;
    this.lastSubmitFailureKind = undefined;
    this.lastSubmitScreenshotDropped = false;
    this.submitNotSent = null;
    // Back in the form when the report is neither sent nor kept.
    const said = { drafts: { ...this.drafts }, chip, intent: this.intent, feeling: this.feeling };
    const shown = { screenshotAttached: this.screenshotAttached, screenshotPreview: this.screenshotPreview, screenshotByUser: this.screenshotByUser, elementSelected: this.elementSelected };
    const settleForm = (outcome?: WidgetSubmitOutcome | null) => {
      this.freshForm();
      const notSent = isNotSentOutcome(outcome);
      // The server refused it: the host has let go of the picture, the words can be sent again.
      if (notSent || outcome?.failureKind === 'permanent' || outcome?.failureKind === 'quota') Object.assign(this, said, notSent && shown);
    };
    this.render();

    // Both sync-void (legacy) and async-outcome host handlers are supported.
    const outcomeP = (async () => {
      try {
        const ret = this.callbacks.onSubmit({
          category,
          ...(userCategory ? { userCategory } : {}),
          description,
          ...(intent ? { intent } : {}),
          ...(feeling ? { feeling } : {}),
        });
        if (ret && typeof (ret as Promise<WidgetSubmitOutcome | void>).then === 'function') {
          return ((await ret) as WidgetSubmitOutcome | void) ?? null;
        }
        return null;
      } catch {
        // The retry queue handles delivery in the background; degrade the receipt instead of blocking.
        return { reportId: null, queuedOffline: true } as WidgetSubmitOutcome;
      }
    })();
    let settled: WidgetSubmitOutcome | null | undefined;
    void outcomeP.then((outcome) => {
      settled = outcome;
      // Sent or kept: the words are with the report now. Not when they come back into the form,
      // and what they already type for the next report stays.
      if (!isNotSentOutcome(outcome) && outcome?.failureKind !== 'permanent' && outcome?.failureKind !== 'quota') {
        if (this.isOpen && !this.submitting) this.keepDraft();
        else void this.callbacks.draft?.keep();
      }
    });

    // The receipt appears within one breath even on a slow network; the
    // outcome patches it in place. No auto-close: it stays until Done / ✕ / Esc.
    // A report blocked on the device never gets a receipt: the reporter stays
    // on the report step with their text and a plain "not sent" line.
    const sentFrom = this.openCount;
    this.successTimer = setTimeout(() => {
      this.successTimer = null;
      // Closed (and maybe reopened) within the breath: the receipt belongs to
      // that panel, not this one. Without this, a reporter who sent, closed and
      // reopened within 500 ms landed on the old receipt with their new text gone.
      if (sentFrom !== this.openCount || !this.isOpen) return;
      if (isNotSentOutcome(settled)) {
        this.showNotSent(settled.failureKind);
        return;
      }
      this.step = 'success';
      settleForm(settled);
      // An outcome already known (e.g. a revoked key) shows at once: never "Sent" first (UW-KEY).
      this.lastSubmitFailureKind = settled?.failureKind;
      this.render();
      if (!settled?.failureKind) this.announce(this.rc.ui.sent);
      void outcomeP.then((outcome) => {
        // Another report or another opening since: this answer is not about what is on screen.
        if (!outcome || !this.isOpen || at !== this.submittedAt) return;
        const receipt = this.step === 'success';
        // Already writing the next one: that stays, also an idea that still needs its words.
        if (!receipt && (this.chip || this.canSend())) return;
        settleForm(outcome);
        // A slow on-device check (e.g. a WASM classifier) can block after the receipt showed.
        if (isNotSentOutcome(outcome)) {
          this.showNotSent(outcome.failureKind);
          return;
        }
        if (!receipt) return;
        this.lastReportId = outcome.reportId ?? null;
        this.lastSubmitQueuedOffline = Boolean(outcome.queuedOffline);
        this.lastSubmitFailureKind = outcome.failureKind;
        this.lastSubmitScreenshotDropped = Boolean(outcome.screenshotDropped);
        this.render();
      });
    }, 500);
  }

  /** From the receipt back to the form with the reporter's text, saying the report was not sent. */
  private showNotSent(kind: NotSentKind): void {
    this.submitting = false;
    if (this.step === 'success') this.step = 'report';
    this.submitNotSent = kind;
    this.render();
    const s3 = this.locale.step3;
    this.announce(kind === 'throttled' ? s3.notSentThrottled : kind === 'not_saved' ? s3.notSentNotSaved : s3.notSentBlocked);
  }

  // ─── Your reports ──────────────────────────────────────────────────

  private async loadFeatureBoard(): Promise<void> {
    this.step = 'roadmap';
    this.listLoading = true;
    this.reporterError = null;
    this.render();
    try {
      this.featureBoard = await this.callbacks.onFeatureBoardRequest?.() ?? [];
    } catch (err) {
      this.reporterError = err instanceof Error ? err.message : 'Could not load community ideas.';
    } finally {
      this.listLoading = false;
      this.render();
    }
  }

  private async voteFeatureBoard(requestId: string): Promise<void> {
    if (!this.callbacks.onFeatureBoardVote || this.actionPending) return;
    this.actionPending = true;
    this.render();
    try {
      await this.callbacks.onFeatureBoardVote(requestId);
      this.featureBoard = await this.callbacks.onFeatureBoardRequest?.() ?? this.featureBoard;
    } catch (err) {
      this.reporterError = err instanceof Error ? err.message : 'Could not update vote.';
    } finally {
      this.actionPending = false;
      this.render();
    }
  }

  private async runThreadAction(fallbackError: string, action: (reportId: string) => Promise<unknown>): Promise<boolean> {
    // Run a thread action (feedback / reopen) without leaving or blanking the
    // thread: the action buttons disable, then status + timeline refresh in place.
    const reportId = this.selectedReportId;
    if (!reportId || this.actionPending) return false;
    this.actionPending = true;
    this.actionError = null;
    this.render();
    try {
      await action(reportId);
      await this.refreshReporterInboxQuiet();
      await this.openThread(reportId, true);
      return true;
    } catch (err) {
      this.actionError = err instanceof Error ? err.message : fallbackError;
      return false;
    } finally {
      this.actionPending = false;
      this.render();
    }
  }

  private async submitReporterReopen(): Promise<void> {
    await this.runThreadAction('Could not reopen report.', async (reportId) => {
      if (this.callbacks.onReporterReopen) await this.callbacks.onReporterReopen(reportId, 'Not fixed for me');
      else await this.callbacks.onReporterFeedback?.(reportId, 'not_fixed', 'Not fixed for me');
    });
  }

  private async submitReporterFeedback(signal: string): Promise<void> {
    await this.runThreadAction('Could not send feedback.', (reportId) =>
      Promise.resolve(this.callbacks.onReporterFeedback?.(reportId, signal)));
  }

  /** Refresh "Your reports" quietly (badge + list + open row); never disturbs what the reporter is typing. */
  async refreshReporterInboxQuiet(): Promise<void> {
    try {
      const req = this.callbacks.onReporterReportsRequest?.();
      this.reporterReports = req ? await withDeadline(req, REPORTER_READ_DEADLINE_MS) : [];
      if (this.isOpen) this.render();
    } catch {
      // Non-fatal background poll — errors surface only inside the inbox UI.
    }
  }

  private async loadReporterReports(): Promise<void> {
    this.ensureOpen();
    this.step = 'reports';
    this.listLoading = true;
    this.reporterError = null;
    this.render();
    try {
      const req = this.callbacks.onReporterReportsRequest?.();
      this.reporterReports = req ? await withDeadline(req, REPORTER_READ_DEADLINE_MS) : [];
    } catch {
      this.reporterError = this.rc.ui.loadError;
    } finally {
      this.listLoading = false;
      this.render();
    }
  }

  /** "Track it" on the receipt → that report's thread. */
  private async openTrackedReport(reportId: string): Promise<void> {
    await this.loadReporterReports();
    // The reporter may have navigated (or closed) while the list loaded.
    if (this.isOpen && this.step === 'reports') await this.openThread(reportId);
  }

  private async openThread(reportId: string, quiet = false): Promise<void> {
    // Open (or refresh) a thread. The card paints at once from the list row;
    // only the timeline shows a skeleton. `quiet` keeps what is on screen.
    if (this.selectedReportId !== reportId) {
      // A different thread: drop the other thread's draft, replies and errors.
      delete this.drafts['reporter-reply'];
      this.reporterComments = [];
      this.timeline = null;
      this.pendingReplies = [];
      this.actionError = null;
      quiet = false;
    }
    this.selectedReportId = reportId;
    this.step = 'report-detail';
    this.threadError = null;
    if (!quiet) {
      this.threadLoading = true;
      this.render();
      this.markRead(reportId);
    }
    try {
      // A read that never settles used to leave "Loading thread…" up forever
      // (live, 2026-10-02); the deadline turns it into a retryable error.
      const detail = this.callbacks.onReporterReportRequest?.(reportId);
      const res = detail ? await withDeadline(detail, REPORTER_READ_DEADLINE_MS) : null;
      if (res) {
        if (this.selectedReportId === reportId) {
          this.timeline = res.timeline ?? null;
          if (res.report) this.reporterReports = this.reporterReports.map((r) => (r.id === reportId ? { ...r, ...res.report } : r));
        }
      } else {
        // Servers before the v2 detail route: the comments call.
        const req = this.callbacks.onReporterCommentsRequest?.(reportId);
        const comments = req ? await withDeadline(req, REPORTER_READ_DEADLINE_MS) : [];
        if (this.selectedReportId === reportId) this.reporterComments = comments;
      }
    } catch {
      if (this.selectedReportId === reportId) this.threadError = this.rc.ui.loadError;
    } finally {
      this.threadLoading = false;
      this.render();
    }
  }

  /** Opening a thread marks its updates read so the badge goes down (§2.3). */
  private markRead(reportId: string): void {
    const row = this.reporterReports.find((r) => r.id === reportId);
    if (!row?.unread_count) return;
    row.unread_count = 0;
    void Promise.resolve(this.callbacks.onReporterMarkRead?.(reportId)).catch(() => {});
  }

  /** Optimistic reply: the bubble shows at once as "Sending…", then lands or offers Retry. */
  private submitReporterReply(): void {
    const live = this.panel.querySelector<HTMLTextAreaElement>('[data-role="reporter-reply"]');
    const body = (live?.value ?? '').trim();
    if (!body || !this.selectedReportId) return;
    const id = ++this.replySeq;
    this.pendingReplies.push({ id, body, state: 'sending' });
    delete this.drafts['reporter-reply'];
    if (live) { live.value = ''; autoGrow(live); }
    void this.sendPendingReply(id);
  }

  private async sendPendingReply(id: number): Promise<void> {
    const pending = this.pendingReplies.find((p) => p.id === id);
    const reportId = this.selectedReportId;
    if (!pending || !reportId) return;
    pending.state = 'sending';
    this.render();
    this.announce(this.rc.ui.sending);
    try {
      await withDeadline(Promise.resolve(this.callbacks.onReporterReply?.(reportId, pending.body)), REPORTER_READ_DEADLINE_MS);
      await this.openThread(reportId, true);
      this.pendingReplies = this.pendingReplies.filter((p) => p.id !== id);
      this.render();
      this.announce(this.rc.ui.sent);
    } catch {
      pending.state = 'failed';
      this.render();
      this.announce(this.rc.ui.sendFailed);
    }
  }

  // ─── Opt-in channels (§4.1) ────────────────────────────────────────

  private async saveEmailOptIn(): Promise<void> {
    const email = (this.panel.querySelector<HTMLInputElement>('[data-role="optin-email"]')?.value ?? '').trim();
    if (!isPlausibleReporterEmail(email) || !this.callbacks.onReporterEmailOptIn) {
      this.emailState = 'invalid';
      this.render();
      return;
    }
    this.emailState = 'saving';
    this.render();
    try {
      await this.callbacks.onReporterEmailOptIn(email);
      this.emailState = 'saved';
    } catch {
      this.emailState = 'error';
    }
    this.render();
  }

  private async subscribePush(): Promise<void> {
    if (!this.callbacks.onReporterPushSubscribe || this.pushState === 'asking') return;
    // Called synchronously from the click so the permission prompt keeps its user activation.
    const pending = this.callbacks.onReporterPushSubscribe();
    this.pushState = 'asking';
    this.render();
    try {
      await pending;
      this.pushState = 'on';
    } catch {
      this.pushState = 'error';
    }
    this.render();
  }

  // ─── Toast on next visit (§4.2) ────────────────────────────────────

  /**
   * One toast near the launcher: "The developer replied to your report",
   * "Fixed in v1.4", "3 updates on your reports". Suppressed wherever the
   * launcher is (hidden routes, hideOnSelector, hide()). View opens the thread.
   */
  async showUpdatesToast(reports: MushiReporterReport[]): Promise<boolean> {
    const toast = (await loadViews()).pickUpdateToast(reports, this.lang, this.rc.ui.toastReplied);
    const shown = !!toast && this.showUpdateToast(toast);
    if (shown) this.toastAgain = () => void this.showUpdatesToast(reports);
    return shown;
  }

  /**
   * Fetch the on-demand views chunk ahead of need (the SDK calls this at idle
   * on a device that has filed a report, so Your reports opens instantly).
   * Devices that never filed one never download it. Never rejects.
   */
  async preloadViews(): Promise<void> {
    try {
      await loadViews();
      this.viewsFailed = false;
    } catch {
      // A failed chunk fetch (offline, CSP) is retried on Try again or the next open.
      viewsLoading = null;
      this.viewsFailed = true;
    }
  }

  showUpdatesFeedToast(updates: MushiReporterUpdates, reports: MushiReporterReport[], onSeen: () => void): boolean {
    // The toast from GET /v1/reporter/updates (core's wording), naming the report when there is one.
    const reportId = reporterToastReportId(updates);
    const row = reportId ? reports.find((r) => r.id === reportId) : undefined;
    const detail = row?.title ?? row?.summary ?? (reportId ? updates.latest[0]?.preview : undefined);
    const shown = this.showUpdateToast({ text: reporterToastMessage(updates, this.lang), reportId, detail, onSeen });
    if (shown) this.toastAgain = () => void this.showUpdatesFeedToast(updates, reports, onSeen);
    return shown;
  }

  showUpdateToast(update: { text: string; reportId?: string | null; detail?: string; onSeen?: () => void }): boolean {
    if (this.isOpen || !this.triggerVisible || this.triggerHiddenByScroll || this.isMobileSmartHidden() || this.isRouteHidden() || this.isSuppressedByHost()) return false;
    this.removeToast();
    const toast = document.createElement('div');
    toast.className = `mushi-toast ${this.config.trigger === 'banner' ? `banner-${this.config.bannerConfig?.position ?? 'top'}` : this.config.position}`;
    toast.setAttribute('role', 'status');
    toast.style.zIndex = String(this.config.zIndex + 1);
    const text = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = update.text;
    text.append(strong);
    if (update.detail) {
      const small = document.createElement('small');
      small.textContent = update.detail;
      text.append(small);
    }
    // Opened or closed by the person. Leaving the page or opening the widget another way is neither.
    const close = () => {
      this.removeToast();
      update.onSeen?.();
    };
    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'mushi-btn';
    view.textContent = this.rc.ui.view;
    view.addEventListener('click', () => {
      close();
      const id = update.reportId;
      if (id) void this.loadReporterReports().then(() => { if (this.isOpen && this.step === 'reports') void this.openThread(id); });
      else this.openReporter();
    });
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'mushi-icon-btn';
    dismiss.textContent = '✕';
    dismiss.setAttribute('aria-label', this.locale.widget.close);
    dismiss.addEventListener('click', close);
    toast.append(text, view, dismiss);
    // With no launcher nothing has measured since the page settled.
    if (!this.triggerEl) this.barClearance = this.measureFixedBars();
    this.placeToast(toast);
    this.shadow.insertBefore(toast, this.panel);
    this.toastEl = toast;
    return true;
  }

  removeToast(): void {
    this.toastAgain = null;
    this.toastEl?.remove();
    this.toastEl = null;
  }

  // ─── Focus + announcements ─────────────────────────────────────────

  private rememberOpener(): void {
    const active = document.activeElement as HTMLElement | null;
    this.opener = active === this.host ? (this.shadow.activeElement as HTMLElement | null) : active;
  }

  private restoreOpenerFocus(): void {
    // Return focus to whatever opened the dialog; the trigger may have been rebuilt meanwhile.
    const target = this.opener?.isConnected ? this.opener : this.opener?.classList.contains('mushi-trigger') ? this.triggerEl : null;
    this.opener = null;
    if (target && target !== document.body) target.focus({ preventScroll: true });
  }

  /** Polite screen-reader announcement ("Sent", "Reply sent", errors). */
  private announce(text: string): void {
    this.live.textContent = '';
    setTimeout(() => { this.live.textContent = text; }, 30);
  }

  /** Open the widget on "Your reports" (`sdk.openReporter()`, the banner's link, a toast). */
  openReporter(): void {
    void this.loadReporterReports();
  }

  /* ── Marketing / Playwright recorder (debug GIF capture) ─────────── */
  // Hooks for `window.__mushiRecorder` (marketing-recorder.ts, `debug: true`
  // only). Tagged @internal: not supported public API, may change any release.

  /** @internal */
  getRecorderStep(): WidgetStep {
    return this.step;
  }

  /** @internal QA / Playwright: report-screen IA without piercing the shadow root. */
  getRecorderCategoryStepIA(): {
    sectionLabel: string;
    moreToggle: boolean;
    footerStepIndicators: number;
  } {
    return {
      sectionLabel: this.shadow.querySelector('#mushi-title')?.textContent?.trim() ?? '',
      moreToggle: !!this.shadow.querySelector('[data-action="toggle-more-nav"]'),
      footerStepIndicators: 0,
    };
  }

  /** @internal */
  getRecorderTrigger(): Element | null {
    return this.triggerEl;
  }

  /** @internal */
  getRecorderCategoryButton(category: MushiReportCategory): Element | null {
    // The built-in types are no longer tiles: the recorder's cursor goes to ① instead.
    return this.shadow.querySelector(`[data-category="${category}"]`) ?? this.shadow.querySelector('[data-role="trying"]');
  }

  /** @internal */
  getRecorderIntentButton(label: string): Element | null {
    return Array.from(this.shadow.querySelectorAll<HTMLElement>('[data-intent]')).find((el) => el.dataset.intent === label) ?? null;
  }

  /** @internal */
  getRecorderSubmitButton(): Element | null {
    return this.shadow.querySelector('[data-action="submit"]');
  }

  /** @internal */
  recorderClickTrigger(): void {
    if (this.isOpen) this.close();
    this.open();
  }

  /** @internal */
  recorderSelectCategory(category: MushiReportCategory): void {
    if (!this.isOpen) this.open();
    this.step = 'report';
    this.chip = category;
    this.intent = null;
    this.render();
  }

  /** @internal */
  recorderSelectIntent(label: string): void {
    if (!this.isOpen || this.step !== 'report') return;
    this.intent = label;
    this.render();
  }

  /** @internal */
  recorderFocusDescription(): void {
    this.shadow.querySelector<HTMLTextAreaElement>('[data-role="description"]')?.focus();
  }

  /** @internal */
  recorderSubmit(): void {
    this.submitReport();
  }

  /** @internal */
  recorderOpenMyReports(): void {
    void this.loadReporterReports();
  }
}

/** Selector that finds the replacement of a control after a patch. */
/** A label, not a glyph (🐛, 🐞, 🇯🇵): it needs the FAB or a vertical tab face. */
function isTextLabel(text: string): boolean {
  return Array.from(text.trim()).length > 2;
}

/** A horizontal anchor / inset, `draggable` or a text label: the host shaped the FAB on purpose. */
function placesLauncher(config: MushiWidgetConfig): boolean {
  const { anchor, inset } = config;
  return Boolean(
    config.draggable || isTextLabel(config.triggerText ?? '') ||
    anchor?.left !== undefined || anchor?.right !== undefined ||
    inset?.left !== undefined || inset?.right !== undefined,
  );
}

function focusKey(el: HTMLElement): string | null {
  const d = el.dataset;
  if (d.role) return `[data-role="${d.role}"]`;
  if (d.category) return `[data-category="${attr(d.category)}"]`;
  if (d.intent) return `[data-intent="${attr(d.intent)}"]`;
  if (d.reportId) return `[data-report-id="${attr(d.reportId)}"]`;
  if (d.action) return `[data-action="${d.action}"]${d.value ? `[data-value="${attr(d.value)}"]` : ''}`;
  return null;
}

/** Escape a value for a double-quoted attribute selector. */
function attr(v: string): string {
  return v.replace(/["\\]/g, '\\$&');
}

/** Grow a composer from one line up to four (§2.3). */
function autoGrow(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
}

/** Copy the receipt id, flipping the label to "Copied ✓" briefly. */
function copyId(btn: HTMLElement): void {
  const id = btn.dataset.copyId;
  if (!id) return;
  const restore = btn.textContent;
  const done = () => {
    btn.textContent = 'Copied ✓';
    window.setTimeout(() => { if (btn.isConnected) btn.textContent = restore; }, 1600);
  };
  try {
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(id).then(done, done);
    else done();
  } catch {
    done();
  }
}
