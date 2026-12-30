/**
 * FILE: apps/admin/src/pages/SettingsPage.tsx
 * PURPOSE: Tabbed shell for project settings. Each tab is a few panels, one
 *          per topic, holding rows (components/settings/SettingsRow.tsx, ADR
 *          0147), with at most one alert above them; endpoints and raw numbers
 *          sit in a collapsed "Developer details" at the bottom.
 *
 *          Tab choice: the ?tab= link wins, then the tab you last used on this
 *          project (remembered in this browser), then Quick mode's pick.
 *          Old tab ids (`firecrawl`, `health`, …) go through
 *          lib/settingsTabs.ts: the URL is rewritten to the new tab, with the
 *          section it pointed at as the #hash, and the page scrolls there.
 *
 *          The count beside a tab and the AI keys alert are worked out from the
 *          same saved-keys list the key rows use (ByokPoolProvider +
 *          keyStatus.ts), so the two can never disagree. Each tab's alert is
 *          about that tab only.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PAGE_CONTENT_STACK } from '../lib/pageLayout';
import { PageScopeHint, SegmentedControl, StatCard } from '../components/ui';
import { NumbersUnread } from '../components/ui/numbers-unread';
import { PageHeaderBar } from '../components/PageHeaderBar';
import { docsUrl } from '../lib/docsUrl';
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture';
import { ReadOnlyLine } from '../components/ReadOnlyLine';
import { AdminOnlyLine } from '../components/settings/AdminOnlyLine';
import { OnePromptDoor } from '../components/settings/OnePromptDoor';
import { GeneralPanel } from '../components/settings/GeneralPanel';
import { AutofixModePanel } from '../components/settings/AutofixModePanel';
import { SpendLimitsPanel } from '../components/settings/SpendLimitsPanel';
import { AccountWideSettings } from '../components/settings/AccountWideSettings';
import { CloseAccountCard } from '../components/settings/CloseAccountCard';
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
import { NoticeSettings } from '../components/settings/NoticeSettings'
import { SidebarPagesPanel } from '../components/settings/SidebarPagesPanel';
import { DisplayPreferences } from '../components/DisplayPreferences';
import { useFocusMode } from '../lib/focusMode';
import { SettingsIntegrationsReadout } from '../components/settings/SettingsIntegrationsReadout';
import { SettingsStatusBanner, settingsNotice, settingsTabCounts } from '../components/settings/SettingsStatusBanner';
import { SettingsSectionJump } from '../components/settings/SettingsSectionJump';
import { savedFixBranchInvalid } from '../components/settings/fixBranchField';
import { SettingsList } from '../components/settings/SettingsRow';
import { DeveloperDetails, SettingsFold } from '../components/ui/DeveloperDetails';
import { ByokPoolProvider, useByokPool } from '../components/settings/ByokPoolContext';
import { hasWorkingPoolKey, summarizeKeys, type KeySummary } from '../components/settings/keyStatus';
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
import { settingsLinks } from '../lib/statCardLinks';
import { useRealtimeReload } from '../lib/realtime';
import { StartingPointSettings } from '../components/settings/StartingPointSettings';
import { useStartingPointOn } from '../lib/startingPoint'

/** Sections behind the General tab's "Fixes and CI" toggle that links point at. */
const FIXES_AND_CI_ANCHORS: readonly string[] = [
  SETTINGS_SECTION_IDS.verifiedMerge,
  SETTINGS_SECTION_IDS.ciCost,
  SETTINGS_SECTION_IDS.ciPolicy,
];

/** Tabs with something in them before there is an app: your account and this browser. */
const ACCOUNT_TABS: readonly SettingsTabId[] = ['general', 'security', 'display'];

export function SettingsPage() {
  const entitlements = useEntitlements();
  const byokEnabled = !entitlements.loading && entitlements.has('byok');
  return (
    <ByokPoolProvider enabled={byokEnabled}>
      <SettingsPageBody byokEnabled={byokEnabled} entitlements={entitlements} />
    </ByokPoolProvider>
  );
}

function SettingsPageBody({
  byokEnabled,
  entitlements,
}: {
  byokEnabled: boolean;
  entitlements: ReturnType<typeof useEntitlements>;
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
    error: statsError,
    reload: reloadStats,
    lastFetchedAt,
    isValidating,
  } = usePageData<SettingsStats>(statsPath);
  const stats = { ...EMPTY_SETTINGS_STATS, ...statsData };
  // Until the summary is read, nothing on the page may state its empty default ("The bug widget is
  // off", a count on a tab, "Slack can't post"). Every tab reads its own settings and works without it.
  const statsRead = Boolean(statsData);
  // The same read GeneralPanel makes (concurrent reads share one request):
  // the cards below it wait for it, so its growth never pushes them.
  const generalSettings = usePageData<unknown>(active === 'general' && activeProjectId ? '/v1/admin/settings' : null);
  const generalLoaded = !generalSettings.loading;
  // A saved fix-branch pattern the rule no longer allows: the banner says so
  // with the keys, instead of only the field halfway down General.
  const branchPatternInvalid = savedFixBranchInvalid(
    (generalSettings.data as { fix_branch_template?: string | null } | null | undefined)?.fix_branch_template,
  );

  const pool = useByokPool(byokEnabled);
  const keySummary: KeySummary | null = useMemo(() => {
    if (!byokEnabled || !pool.data) return null;
    return summarizeKeys(pool.data.keys ?? [], pool.data.legacyKeys ?? []);
  }, [byokEnabled, pool.data]);
  const hasAnthropicKey = useMemo(() => {
    if (!pool.data) return stats.byokAnthropicConfigured || !statsRead;
    return (
      hasWorkingPoolKey(pool.data.keys ?? [], 'anthropic') ||
      (pool.data.legacyKeys ?? []).some((k) => k.provider_slug === 'anthropic')
    );
  }, [pool.data, stats.byokAnthropicConfigured, statsRead]);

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
  useScrollToHash(!entitlements.loading && !poolPending && (active !== 'general' || generalLoaded));

  const criticalCount =
    (keySummary ? keySummary.attention + keySummary.expiring : stats.byokKeysFailing) +
    (!hasAnthropicKey ? 1 : 0) +
    (statsRead && !stats.sdkConfigEnabled ? 1 : 0) +
    (keySummary ? keySummary.checking : stats.byokKeysUntested);

  usePublishPageContext({
    route: '/settings',
    title: `${SETTINGS_TAB_LABELS[active]} · Settings`,
    about: SETTINGS_TAB_DESCRIPTIONS[active],
    filters: { tab: active, project_id: activeProjectId ?? undefined },
    criticalCount,
  });

  // What each tab needs from the person, beside its name: a tab never carries another tab's notice.
  const tabCounts = settingsTabCounts(statsRead ? stats : null, keySummary, branchPatternInvalid);
  const tabOptions = SETTINGS_TAB_IDS.map((id) => ({ id, label: SETTINGS_TAB_LABELS[id], count: tabCounts[id] }));

  // The tabs are the page's views, in the bar at every width.
  const tabs = (options: ReadonlyArray<{ id: SettingsTabId; label: string; count?: number }>) => (
    <div data-testid="settings-tab-strip" className="min-w-0">
      <SegmentedControl appearance="tabs" value={active} onChange={setActive} options={options} ariaLabel="Settings sections" scrollable />
    </div>
  );
  const accountTabs = SETTINGS_TAB_IDS.filter((id) => ACCOUNT_TABS.includes(id) || id === active).map((id) => ({ id, label: SETTINGS_TAB_LABELS[id] }));

  const displayPreferences = (
    <div data-testid="settings-display">
      <SettingsList title="Display" description="Saved in this browser. The same controls are in the menu under your name at the foot of the sidebar.">
        <DisplayPreferences layout="page" focusMode={focusMode} onFocusChange={setFocusMode} />
      </SettingsList>
    </div>
  );

  // No app picked: what belongs to the account (sign-in, passkeys, closing it) and to this browser
  // (display) still works. Only the tabs about an app say to add one.
  if (!activeProjectId) {
    const accountTab = ACCOUNT_TABS.includes(active);
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-settings">
        <PageHeaderBar title={copy?.title ?? 'Settings'} strip={tabs(accountTabs)} />
        <PageScopeHint
          text={
            copy?.description ??
            'Per-project alerts, your AI keys, the bug widget, and developer options for the project you pick.'
          }
        />
        <div role="tabpanel" id={`settings-panel-${active}`} aria-labelledby={`settings-tab-${active}`} className={PAGE_CONTENT_STACK}>
          {active === 'general' || !accountTab ? <NoAppState purpose="change its settings" /> : null}
          {active === 'general' ? (
            <>
              <AccountWideSettings />
              <CloseAccountCard id={SETTINGS_SECTION_IDS.closeAccount} />
            </>
          ) : null}
          {active === 'security' ? <SecuritySettingsPanel /> : null}
          {active === 'display' ? (
            <>
              {displayPreferences}
              <NoticeSettings />
            </>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-settings">
      <PageHeaderBar
        title={copy?.title ?? 'Settings'}
        strip={tabs(tabOptions)}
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

      <OnePromptDoor />

      {/* Keyed by app: a panel's unsaved edits and loaded values belong to the app they were read
          from, so switching apps in the header starts it again instead of saving them onto the other app. */}
      <div
        key={activeProjectId}
        role="tabpanel"
        id={`settings-panel-${active}`}
        aria-labelledby={`settings-tab-${active}`}
        className={PAGE_CONTENT_STACK}
      >
        {/* Every tab but Display is about the app; what is yours alone on them stays yours. */}
        {active === 'display' ? null : <ReadOnlyLine />}
        {active === 'general' || active === 'voice' ? <AdminOnlyLine /> : null}
        {/* Without the summary the tabs carry no counts and no alert: say so, never a calm page. */}
        {statsError && !statsRead ? <NumbersUnread what="what still needs you on these tabs" failed onRetry={reloadAll} /> : null}
        {/* One alert for this tab, over its panels (ADR 0147). */}
        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.status,
              show: settingsNotice(statsRead ? stats : null, active, branchPatternInvalid) !== null,
              children: (
                <SettingsStatusBanner
                  tab={active}
                  stats={statsRead ? stats : null}
                  branchPatternInvalid={branchPatternInvalid}
                  onFixBranch={() => document.getElementById('fix-branch')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                />
              ),
            },
          ]}
        />
        {active === 'general' && (
          <>
            <SettingsSectionJump />
            {/* The General panel grows from a short skeleton when its settings land; cards rendered
                below it were pushed off screen (layout shift 0.53, measured 2026-10-24). What it is
                given mounts with its settings, and the rest once they have loaded. */}
            <GeneralPanel slackCanPost={statsRead ? stats.slackCanPost : null}>
              <AutofixModePanel />
              <SpendLimitsPanel marks={settingMarks.marks} />
            </GeneralPanel>
            {generalLoaded && (
              <>
                <SettingsFold
                  id="settings-fixes-ci"
                  title="Fixes and CI"
                  holds={['PR review', 'Verified merge', 'CI cost', 'CI policy']}
                  open={showFixesAndCi}
                  onToggle={() => setShowFixesAndCi(!showFixesAndCi)}
                />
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
            <SettingsList title="On each bug">
              <KnownIssuesSearchCard projectId={activeProjectId} id={SETTINGS_SECTION_IDS.knownIssuesSearch} />
              <AcceptanceCheckSettingsCard projectId={activeProjectId} id={SETTINGS_SECTION_IDS.acceptanceChecks} />
            </SettingsList>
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
            {displayPreferences}
            <NoticeSettings />
            <StartingPointSettings applies={startingPointApplies} />
            <div id={SETTINGS_SECTION_IDS.sidebarPages} className="scroll-mt-6 space-y-4">
              <SidebarPagesPanel />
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
