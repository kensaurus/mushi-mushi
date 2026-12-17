/**
 * FILE: apps/admin/src/pages/SettingsPage.tsx
 * PURPOSE: Tabbed shell for project settings. Each tab is one card holding a
 *          list of rows (components/settings/SettingsRow.tsx); endpoints and
 *          raw numbers sit in a collapsed "Developer details" at the bottom.
 *
 *          Tab choice: the ?tab= link wins, then the tab you last used on this
 *          project (remembered in this browser), then Quick mode's pick.
 *          Old tab ids (`firecrawl`, `health`, …) go through
 *          lib/settingsTabs.ts: the URL is rewritten to the new tab, with the
 *          section it pointed at as the #hash, and the page scrolls there.
 *
 *          The banner and the AI keys tab badge are worked out from the same
 *          saved-keys list the key rows use (ByokPoolProvider + keyStatus.ts),
 *          so the banner can never say "all good" while a row says otherwise.
 *          Sentry on that banner is the same verdict as Integrations
 *          (useSentryConnectionQuery), not only the saved DSN.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PAGE_CONTENT_STACK } from '../lib/pageLayout';
import { Btn, Card, PageScopeHint, SegmentedControl, StatCard, ErrorAlert } from '../components/ui';
import { PageHeaderBar } from '../components/PageHeaderBar';
import { docsUrl } from '../lib/docsUrl';
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture';
import { GeneralPanel } from '../components/settings/GeneralPanel';
import { AutofixModePanel } from '../components/settings/AutofixModePanel';
import { SpendLimitsPanel } from '../components/settings/SpendLimitsPanel';
import { AccountWideSettings } from '../components/settings/AccountWideSettings';
import { AgentPrReviewCard } from '../components/settings/AgentPrReviewCard';
import { VerifiedMergeCard } from '../components/settings/VerifiedMergeCard';
import { CiCostSettingsCard } from '../components/settings/CiCostSettingsCard';
import { CiPolicyCard } from '../components/settings/CiPolicyCard';
import { SETTINGS_TAB_DESCRIPTIONS, SETTINGS_TAB_LABELS } from '../lib/settingsTabExplainer';
import { ByokPanel } from '../components/settings/ByokPanel';
import { FirecrawlPanel } from '../components/settings/FirecrawlPanel';
import { KnownIssuesSearchCard } from '../components/settings/KnownIssuesSearchCard';
import { AcceptanceCheckSettingsCard } from '../components/settings/AcceptanceCheckSettingsCard';
import { BrowserbasePanel } from '../components/settings/BrowserbasePanel';
import { VoiceIntakePanel } from '../components/settings/VoiceIntakePanel';
import { SecuritySettingsPanel } from '../components/settings/SecuritySettingsPanel';
import { HealthPanel } from '../components/settings/HealthPanel';
import { DevToolsPanel } from '../components/settings/DevToolsPanel';
import { LabsPanel } from '../components/settings/LabsPanel';
import { DisplayPreferences } from '../components/DisplayPreferences';
import { useFocusMode } from '../lib/focusMode';
import { SettingsIntegrationsReadout } from '../components/settings/SettingsIntegrationsReadout';
import { SettingsStatusBanner } from '../components/settings/SettingsStatusBanner';
import { SettingsSectionJump } from '../components/settings/SettingsSectionJump';
import { savedFixBranchInvalid } from '../components/settings/fixBranchField';
import { DeveloperDetails } from '../components/settings/SettingsRow';
import { ByokPoolProvider, useByokPool } from '../components/settings/ByokPoolContext';
import { hasWorkingPoolKey, keysNeedingAction, summarizeKeys, type KeySummary } from '../components/settings/keyStatus';
import {
  EMPTY_SETTINGS_STATS,
  SETTINGS_TAB_IDS,
  type SettingsStats,
  type SettingsTabId,
} from '../components/settings/types';
import {
  SETTINGS_SECTION_IDS,
  isStoredSettingsTab,
  normalizeSettingsLocation,
  resolveSettingsTab,
} from '../lib/settingsTabs';
import { useScrollToHash } from '../lib/useScrollToHash';
import { useActiveProjectId } from '../components/ProjectSwitcher';
import { useSettingMarks } from '../lib/settingMarks';
import { useSetupStatus } from '../lib/useSetupStatus';
import { usePageCopy } from '../lib/copy';
import { usePublishPageContext } from '../lib/pageContext';
import { usePageData } from '../lib/usePageData';
import { usePersistentState } from '../lib/usePersistentState';
import { useEntitlements } from '../lib/useEntitlements';
import {
  byokDetail,
  byokTooltip,
  classifierDetail,
  classifierTooltip,
  routingDetail,
  routingTooltip,
  sdkDetail,
  sdkTooltip,
} from '../lib/statTooltips/settings';
import { slackStatLabel } from '../components/settings/slackAlertStatus';
import { useSentryConnectionQuery } from '../lib/useSentryConnection';
import { settingsLinks } from '../lib/statCardLinks';
import { useRealtimeReload } from '../lib/realtime';
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton';
import { IconSettings } from '../components/icons';
import { StartingPointSettings } from '../components/settings/StartingPointSettings';
import { useStartingPointOn } from '../lib/startingPoint'
import { HelpNote } from '../components/ui/HelpNote'
;

/** Sections behind the General tab's "Fixes and CI" toggle that links point at. */
const FIXES_AND_CI_ANCHORS: readonly string[] = [
  SETTINGS_SECTION_IDS.verifiedMerge,
  SETTINGS_SECTION_IDS.ciCost,
  SETTINGS_SECTION_IDS.ciPolicy,
];

export function SettingsPage() {
  const entitlements = useEntitlements();
  const byokEnabled = !entitlements.loading && entitlements.has('byok');
  return (
    <ByokPoolProvider enabled={byokEnabled}>
      <SettingsPageBody byokEnabled={byokEnabled} entitlementsLoading={entitlements.loading} />
    </ByokPoolProvider>
  );
}

function SettingsPageBody({
  byokEnabled,
  entitlementsLoading,
}: {
  byokEnabled: boolean;
  entitlementsLoading: boolean;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const copy = usePageCopy('/settings');
  const activeProjectId = useActiveProjectId();
  // Who set each spend limit, and whether that was verified (ADR 0144).
  const settingMarks = useSettingMarks(activeProjectId);
  // Pull request review, verified merge, CI cost and CI policy are four long
  // cards most people never change; on a ~2,600-word General tab they wait
  // behind one toggle, and open by themselves when a link points at one of
  // them (integrator's new-user walk, 2026-10-28).
  const fixesAndCiLinked = FIXES_AND_CI_ANCHORS.includes(location.hash.slice(1));
  const [showFixesAndCi, setShowFixesAndCi] = useState(fixesAndCiLinked);
  useEffect(() => {
    if (fixesAndCiLinked) setShowFixesAndCi(true);
  }, [fixesAndCiLinked, location.key]);
  const [focusMode, setFocusMode] = useFocusMode();
  const setup = useSetupStatus(activeProjectId);
  // ADR 0128: the starting point applies to this app (Home last read the flag) or to every account.
  const startingPointApplies = useStartingPointOn(activeProjectId) || setup.data?.starting_point_everyone === true;
  const projectName = setup.activeProject?.project_name ?? null;
  const projectSlug = setup.activeProject?.project_slug ?? null;

  // Stored as a string: a browser may still remember an old id ('health'),
  // which resolveSettingsTab maps onto its new tab.
  const [storedTab, setStoredTab] = usePersistentState<string | null>('settings:tab', null, {
    projectId: activeProjectId,
    validate: isStoredSettingsTab,
  });
  const param = searchParams.get('tab');
  const rememberedTab = resolveSettingsTab(storedTab)?.tab ?? null;
  const active: SettingsTabId = resolveSettingsTab(param)?.tab ?? rememberedTab ?? 'general';

  // An old id in the link (?tab=health) shows the right tab straight away;
  // this then rewrites the URL to the new id and adds the section's #hash.
  useEffect(() => {
    const next = normalizeSettingsLocation(location.search, location.hash);
    if (!next) return;
    navigate(
      { pathname: location.pathname, search: next.search, hash: next.hash },
      { replace: true, preventScrollReset: true },
    );
  }, [location.pathname, location.search, location.hash, navigate]);

  const statsPath = activeProjectId ? '/v1/admin/settings/stats' : null;
  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt,
    isValidating,
  } = usePageData<SettingsStats>(statsPath);
  const stats = { ...EMPTY_SETTINGS_STATS, ...statsData };
  // The same read GeneralPanel makes (concurrent reads share one request):
  // the cards below it wait for it, so its growth never pushes them.
  const generalSettings = usePageData<unknown>(active === 'general' ? '/v1/admin/settings' : null);
  const generalLoaded = !generalSettings.loading;
  // A saved fix-branch pattern the rule no longer allows: the banner says so
  // with the keys, instead of only the field halfway down General.
  const branchPatternInvalid = savedFixBranchInvalid(
    (generalSettings.data as { fix_branch_template?: string | null } | null | undefined)?.fix_branch_template,
  );

  const pool = useByokPool(byokEnabled);
  // Same Sentry verdict as the Integrations card and the Error tracking row.
  // Quick mode waits until it has settled so it does not lock the
  // "connect Sentry" tab before a Working verdict arrives.
  const sentryConn = useSentryConnectionQuery(Boolean(activeProjectId));
  const keySummary: KeySummary | null = useMemo(() => {
    if (!byokEnabled || !pool.data) return null;
    return summarizeKeys(pool.data.keys ?? [], pool.data.legacyKeys ?? []);
  }, [byokEnabled, pool.data]);
  const hasAnthropicKey = useMemo(() => {
    if (!pool.data) return stats.byokAnthropicConfigured;
    return (
      hasWorkingPoolKey(pool.data.keys ?? [], 'anthropic') ||
      (pool.data.legacyKeys ?? []).some((k) => k.provider_slug === 'anthropic')
    );
  }, [pool.data, stats.byokAnthropicConfigured]);

  const reloadAll = useCallback(() => {
    reloadStats();
  }, [reloadStats]);

  useRealtimeReload(['project_settings'], reloadAll, { projectId: activeProjectId });

  const setActive = useCallback(
    (id: SettingsTabId) => {
      setStoredTab(id);
      const next = new URLSearchParams(searchParams);
      if (id === 'general') next.delete('tab');
      else next.set('tab', id);
      setSearchParams(next, { replace: true, preventScrollReset: true });
    },
    [searchParams, setSearchParams, setStoredTab],
  );

  const poolPending = byokEnabled && pool.loading && !pool.data;
  // Scroll to a #section (#firecrawl, #key-supabase, …) once the panels that
  // hold those ids can render: the AI keys rows wait for the saved-keys list.
  // General's lower cards mount only once its settings land, so a link to one
  // of them waits for that or it scrolls before the card exists.
  useScrollToHash(Boolean(statsData) && !entitlementsLoading && !poolPending && (active !== 'general' || generalLoaded));

  // Same count as the banner title (keysNeedingAction): every key row that asks for something.
  const keyProblems = keySummary ? keysNeedingAction(keySummary) : 0;
  const criticalCount =
    (keySummary ? keySummary.attention + keySummary.expiring : stats.byokKeysFailing) +
    (!hasAnthropicKey ? 1 : 0) +
    (!stats.sdkConfigEnabled ? 1 : 0) +
    (keySummary ? keySummary.checking : stats.byokKeysUntested);

  usePublishPageContext({
    route: '/settings',
    title: `${SETTINGS_TAB_LABELS[active]} · Settings`,
    summary: SETTINGS_TAB_DESCRIPTIONS[active],
    filters: { tab: active, project_id: activeProjectId ?? undefined },
    criticalCount,
  });

  const tabOptions = useMemo(
    () =>
      SETTINGS_TAB_IDS.map((id) => ({
        id,
        label: SETTINGS_TAB_LABELS[id],
        count: id === 'byok' && keyProblems > 0 ? keyProblems : undefined,
      })),
    [keyProblems],
  );

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-settings">
        <PageHeaderBar title={copy?.title ?? 'Settings'} />
        <PageScopeHint
          text={
            copy?.description ??
            'Per-project alerts, your AI keys, the bug widget, and developer options for the project you pick.'
          }
        />
        <NoAppState purpose="change its settings" />
      </div>
    );
  }

  if (statsLoading && !statsData) {
    return <PanelSkeleton rows={6} label="Loading settings" />;
  }
  if (statsError) {
    return <ErrorAlert message={`Couldn't load your settings: ${statsError}`} onRetry={reloadAll} />;
  }

  return (
    <div className="space-y-6" data-testid="mushi-page-settings">
      <PageHeaderBar
        title={copy?.title ?? 'Settings'}
        icon={<IconSettings />}
        projectScope={projectName ?? stats.projectName}
        helpTitle={copy?.help?.title ?? 'About Settings'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Settings for the active app: where bug alerts go, your own AI keys (optional), how bugs are sorted, the feedback widget, and developer options.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Send new bugs to a Slack channel with Review and Fix buttons',
            'Turn Sentry errors into Mushi Mushi reports automatically',
            'Use your own Anthropic or OpenAI key so AI usage bills your account',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Each tab is a list. Every row says what it does, whether it works, and the one thing to do next.'
        }
      />

      {/* An old /marketplace link lands here (MB-013, lib/retiredPages.tsx): say where plugins went. */}
      {searchParams.get('retired') === 'plugins' ? (
        <p className="max-w-reading text-sm text-fg-secondary" role="status" data-testid="settings-retired-plugins">
          The Plugins page is retired. Plugins are installed through the API for now:{' '}
          <a href={docsUrl('/plugins')} target="_blank" rel="noreferrer" className="font-medium text-fg underline">
            see the plugin docs
          </a>
          .
        </p>
      ) : null}

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <SettingsStatusBanner
                stats={stats}
                keySummary={keySummary}
                hasAnthropicKey={hasAnthropicKey}
                sentry={sentryConn.view}
                onTab={setActive}
                branchPatternInvalid={branchPatternInvalid}
                onFixBranch={() => document.getElementById('fix-branch')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
              />
            ),
          },
        ]}
      />

      {/* The tabs scroll with their own fade and arrows (ui/strip-scroll). The mask that sat here
          stayed on below sm even with the strip scrolled to its end (walk r9). */}
      <div data-testid="settings-tab-strip">
        <SegmentedControl appearance="tabs"
          value={active}
          onChange={setActive}
          options={tabOptions}
          ariaLabel="Settings sections"
          scrollable
        />
      </div>

      <div
        role="tabpanel"
        id={`settings-panel-${active}`}
        aria-labelledby={`settings-tab-${active}`}
        className="min-w-0 space-y-4"
      >
        {active === 'general' && (
          <>
            <SettingsSectionJump />
            <GeneralPanel slackCanPost={stats.slackCanPost} />
            {/* The General panel grows from a ~320px skeleton to ~3,600px when
                its settings land; cards rendered below it were pushed off
                screen (layout shift 0.53, measured 2026-10-24). They mount once
                it has loaded, below the fold, where growth moves nothing. */}
            {generalLoaded && (
              <>
                <AutofixModePanel />
                <SpendLimitsPanel marks={settingMarks.marks} />
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-edge-subtle px-4 py-3">
                  {/* What the fold holds, as tags like Advanced's (text walls round 3). */}
                  <p className="flex min-w-0 flex-wrap items-center gap-1 text-sm text-fg-secondary">
                    <span className="mr-1 font-medium text-fg">Fixes and CI</span>
                    {['PR review', 'Verified merge', 'CI cost', 'CI policy'].map((t) => (
                      <span key={t} className="rounded-sm border border-edge-subtle px-1 text-2xs">{t}</span>
                    ))}
                  </p>
                  <Btn kind="open" glyph="down"
                    size="sm"
                    variant="ghost"
                    aria-expanded={showFixesAndCi}
                    onClick={() => setShowFixesAndCi(!showFixesAndCi)}
                  >
                    {showFixesAndCi ? 'Hide' : 'Show'}
                  </Btn>
                </div>
                {showFixesAndCi && (
                  <>
                    <AgentPrReviewCard projectId={activeProjectId} />
                    <VerifiedMergeCard projectId={activeProjectId} />
                    <CiCostSettingsCard projectId={activeProjectId} />
                    <CiPolicyCard projectId={activeProjectId} />
                  </>
                )}
                {/* Last, under its own label: onboarding emails and the team Slack bot reach every app. */}
                <AccountWideSettings />
              </>
            )}
          </>
        )}
        {active === 'byok' && <ByokPanel />}
        {active === 'tools' && (
          <>
            <div id={SETTINGS_SECTION_IDS.firecrawl} className="scroll-mt-6 space-y-4">
              <FirecrawlPanel />
            </div>
            <KnownIssuesSearchCard projectId={activeProjectId} id={SETTINGS_SECTION_IDS.knownIssuesSearch} />
            <AcceptanceCheckSettingsCard projectId={activeProjectId} id={SETTINGS_SECTION_IDS.acceptanceChecks} />
            <div id={SETTINGS_SECTION_IDS.browserbase} className="scroll-mt-6 space-y-4">
              <BrowserbasePanel />
            </div>
          </>
        )}
        {active === 'voice' && <VoiceIntakePanel />}
        {active === 'security' && <SecuritySettingsPanel />}
        {active === 'sdk' && (
          <>
            <div id={SETTINGS_SECTION_IDS.connection} className="scroll-mt-6 space-y-4">
              <HealthPanel
                projectId={activeProjectId}
                projectName={projectName ?? stats.projectName}
                projectSlug={projectSlug}
              />
            </div>
            <div id={SETTINGS_SECTION_IDS.debugLogging} className="scroll-mt-6 space-y-4">
              <DevToolsPanel />
            </div>
          </>
        )}
        {active === 'display' && (
          <>
            <Card className="px-4 py-2" data-testid="settings-display">
              <h2 className="pt-1 text-sm font-semibold text-fg">Display</h2>
              <HelpNote>Saved in this browser. The same controls are in the menu under your name at the foot of the sidebar.</HelpNote>
              <DisplayPreferences layout="page" focusMode={focusMode} onFocusChange={setFocusMode} />
            </Card>
            <StartingPointSettings applies={startingPointApplies} />
            <div id={SETTINGS_SECTION_IDS.sidebarPages} className="scroll-mt-6 space-y-4">
              <LabsPanel />
            </div>
          </>
        )}
      </div>

      {stats.projectId ? (
        <DeveloperDetails storageKey="settings" projectId={activeProjectId}>
          <div className="space-y-4">
            <div className="panel--metrics grid gap-0 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label={copy?.statLabels?.byok ?? 'AI keys'}
                value={stats.byokKeysConfigured}
                tooltip={byokTooltip(stats)}
                detail={byokDetail(stats)}
                to={settingsLinks.byok}
              />
              <StatCard
                label={copy?.statLabels?.sdk ?? 'Bug widget'}
                value={stats.sdkConfigEnabled ? 'On' : 'Off'}
                tooltip={sdkTooltip(stats)}
                detail={sdkDetail(stats)}
                to={settingsLinks.sdk}
              />
              <StatCard
                label={copy?.statLabels?.routing ?? 'Alerts'}
                value={
                  [slackStatLabel(stats), stats.sentryConfigured && 'Sentry'].filter(Boolean).join(' · ') || 'None'
                }
                tooltip={routingTooltip(stats)}
                detail={routingDetail()}
                to={settingsLinks.routing}
              />
              <StatCard
                label={copy?.statLabels?.classifier ?? 'Diagnosis model'}
                value={stats.stage2Model?.replace('claude-', '') ?? 'default'}
                tooltip={classifierTooltip(stats)}
                detail={classifierDetail(stats)}
                to={settingsLinks.classifier}
              />
            </div>
            <SettingsIntegrationsReadout stats={stats} fetchedAt={lastFetchedAt} validating={isValidating} />
          </div>
        </DeveloperDetails>
      ) : null}
    </div>
  );
}
