/**
 * FILE: apps/admin/src/components/settings/FirecrawlPanel.tsx
 * PURPOSE: Settings → Web tools → Firecrawl. Firecrawl reads public web pages
 *          (library docs, your live app) for Research, fix context and the
 *          library modernizer. Four rows: whether a key is set, which
 *          websites may be read, how many pages one lookup may read, and
 *          whether to ask Firecrawl to keep nothing (zero data retention,
 *          ADR 0096). Firecrawl never caches the pages Mushi Mushi reads.
 *
 *          The key itself is added, tested and removed only in the AI keys
 *          tab: both used to write the same saved-keys pool, so two editors
 *          for one key was a duplicate. This row shows the same status
 *          (keyStatus.ts) and links there.
 *
 *          Where pages are read (owner 2026-12-09): Firecrawl cloud, or the
 *          person's own Firecrawl server saved with the key. A self-hosted
 *          Firecrawl reads, maps and searches but takes no screenshots, runs no
 *          page actions and has no monitors; the row says so (the server's
 *          web-fetch-provider.ts holds the same table).
 */

import { useState } from 'react';
import { apiFetch } from '../../lib/supabase';
import { usePageData } from '../../lib/usePageData';
import { Btn, InfoHint, ResultChip, Toggle } from '../ui';
import { PageLoadError } from '../PageLoadError';
import { PanelSkeleton } from '../skeletons/PanelSkeleton';
import { ConfigHelp } from '../ConfigHelp';
import { SettingsChangeHint } from './SettingsChangeHint';
import { SettingsFormFooter } from './SettingsFormFooter';
import { countChangedFields, valuesEqual } from './settingsDiff';
import { isByokLocked, useEntitlements } from '../../lib/useEntitlements';
import { UpgradePrompt } from '../billing/UpgradePrompt';
import { describeByokError } from '../../lib/byokErrors';
import { providerPoolKeys, selectPrimaryProviderKey } from './byokPool';
import { useByokPool } from './ByokPoolContext';
import { duplicateKeyCopies, providerStatusView } from './keyStatus';
import { SettingsList, SettingsRow, SettingValue } from './SettingsRow';
import { firecrawlServerLine } from '../../lib/firecrawlServer';

interface FirecrawlConfig {
  configured: boolean;
  keyHint: string | null;
  addedAt: string | null;
  lastUsedAt: string | null;
  testStatus: 'ok' | 'error_auth' | 'error_network' | 'error_quota' | null;
  testedAt: string | null;
  allowedDomains: string[];
  maxPagesPerCall: number;
  /** Ask Firecrawl to keep nothing. Needs a Firecrawl team with zero data retention. */
  zeroDataRetention?: boolean;
}

const NAME = 'Firecrawl';

/** Where the Firecrawl key is managed. */
const FIRECRAWL_KEY_HREF = '/settings?tab=byok#key-firecrawl';

export function FirecrawlPanel() {
  const entitlements = useEntitlements();
  const byokLocked = isByokLocked(entitlements);
  // A viewer reads what is saved; the server takes changes from everyone else.
  const mayEdit = entitlements.canEditProject;
  const {
    data,
    loading,
    error,
    reload: reloadConfig,
  } = usePageData<FirecrawlConfig>('/v1/admin/byok/firecrawl');
  const pool = useByokPool(!byokLocked);
  const cfg = data ?? null;
  const allKeys = pool.data?.keys ?? [];
  const legacyKeys = pool.data?.legacyKeys ?? [];
  const poolKeys = providerPoolKeys(allKeys, 'firecrawl');
  const poolKey = selectPrimaryProviderKey(poolKeys, 'firecrawl');
  const legacyKey = legacyKeys.find((k) => k.provider_slug === 'firecrawl') ?? null;

  const [pending, setPending] = useState(false);
  const [domainsDraft, setDomainsDraft] = useState<string | null>(null);
  const [pagesDraft, setPagesDraft] = useState<number | null>(null);
  const [zdrDraft, setZdrDraft] = useState<boolean | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  if (cfg && domainsDraft === null) setDomainsDraft(cfg.allowedDomains.join('\n'));
  if (cfg && pagesDraft === null) setPagesDraft(cfg.maxPagesPerCall);

  const savedDomains = cfg?.allowedDomains.join('\n') ?? '';
  const savedPages = cfg?.maxPagesPerCall ?? 5;
  const savedZdr = cfg?.zeroDataRetention === true;
  const domains = domainsDraft ?? savedDomains;
  const pages = pagesDraft ?? savedPages;
  const zdr = zdrDraft ?? savedZdr;

  const domainsDirty = !valuesEqual(domains, savedDomains);
  const pagesDirty = !valuesEqual(pages, savedPages);
  const dirty = domainsDirty || pagesDirty || zdr !== savedZdr;
  const changeCount = countChangedFields([
    { current: domains, saved: savedDomains },
    { current: pages, saved: savedPages },
    { current: zdr, saved: savedZdr },
  ]);

  function reload() {
    reloadConfig();
    pool.reload();
  }

  function resetDraft() {
    setDomainsDraft(savedDomains);
    setPagesDraft(savedPages);
    setZdrDraft(savedZdr);
  }

  async function save() {
    setPending(true);
    setFeedback(null);
    const allowedDomains = domains
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch('/v1/admin/byok/firecrawl', {
      method: 'PUT',
      body: JSON.stringify({
        allowedDomains,
        maxPagesPerCall: pages,
        // Only when changed: a database without migration 20261202270000 has no column for it.
        ...(zdr !== savedZdr ? { zeroDataRetention: zdr } : {}),
      }),
    });
    setPending(false);
    if (!res.ok) {
      setFeedback({
        ok: false,
        message: describeByokError(res.error, 'Your changes were not saved. Retry in a moment.').message,
      });
      return;
    }
    setFeedback({ ok: true, message: 'Saved.' });
    setZdrDraft(null);
    reload();
  }

  if (byokLocked) {
    return (
      <SettingsList title="Firecrawl (web pages)">
        <div className="py-3">
          <UpgradePrompt flag="byok" currentPlan={entitlements.planName} />
        </div>
      </SettingsList>
    );
  }

  if (entitlements.loading || loading || pool.loading) {
    return <PanelSkeleton rows={3} label="Loading Firecrawl status" inCard={false} />;
  }
  if (error || pool.error) {
    return (
      <PageLoadError resource="the Firecrawl settings" error={error ?? pool.error} onRetry={reload} />
    );
  }

  const configured = Boolean(poolKey || legacyKey || cfg?.configured);
  const status = providerStatusView('firecrawl', allKeys, legacyKeys, {
    providerName: NAME,
    emptyDetail: "Uses Mushi Mushi's shared key, if the server has one.",
  });
  const keyHint = poolKey?.key_hint ?? legacyKey?.key_hint ?? cfg?.keyHint ?? null;
  // A second copy of the same key is not a backup: AI keys calls it "Same
  // key twice", so the count here leaves it out (round-3 review 2026-11-19).
  const copies = duplicateKeyCopies(poolKeys);
  const backups = poolKeys.filter((k) => !copies.has(k.id)).length - 1;

  return (
    <>
      <SettingsList
        title="Firecrawl (web pages)"
        description="Optional. Lets Mushi Mushi read public web pages, such as library docs, when it researches a bug or suggests a library update. Mushi Mushi keeps results for a day; Firecrawl is asked not to cache them."
      >
        <SettingsRow
          title="Firecrawl key"
          purpose={
            keyHint
              ? <>Your key <code>{keyHint}</code>{backups > 0 ? `, plus ${backups} backup${backups > 1 ? 's' : ''}` : ''}.</>
              : 'Use your own Firecrawl account instead of the shared one.'
          }
          status={status}
          action={
            mayEdit ? (
              <Btn kind="open" size="sm" variant="ghost" to={FIRECRAWL_KEY_HREF}>
                {configured ? 'Manage key in AI keys' : 'Add key in AI keys'}
              </Btn>
            ) : null
          }
        />

        {configured ? (
          <SettingsRow
            title="Where pages are read"
            purpose={(() => {
              const s = firecrawlServerLine(poolKey?.base_url);
              return (
                <>
                  {/* What it can do sits in the (i); what it cannot stays on screen (text walls round 3). */}
                  <span className="inline-flex items-center gap-1">
                    <span className="font-medium text-fg">{s.where}</span>
                    <InfoHint content={s.can} />
                  </span>
                  {s.cannot ? <span className="block text-fg-secondary">{s.cannot}</span> : null}
                </>
              );
            })()}
            action={
              mayEdit ? (
                <Btn kind="open" size="sm" variant="ghost" to={FIRECRAWL_KEY_HREF}>
                  Change in AI keys
                </Btn>
              ) : null
            }
          />
        ) : null}

        {mayEdit ? null : (
          <>
            <SettingsRow
              title="Allowed websites"
              purpose="Only these websites are read."
              action={<SettingValue><span className="whitespace-pre-line">{savedDomains || 'Any public website'}</span></SettingValue>}
            />
            <SettingsRow
              title="Pages per lookup"
              tag="Lower costs less"
              purpose="The most pages one lookup may read. Lower keeps costs down; higher finds more."
              action={<SettingValue>{savedPages}</SettingValue>}
            />
            <SettingsRow
              title="Zero data retention"
              tag="Needs a Firecrawl plan that offers it"
              purpose="Ask Firecrawl to keep nothing from each request."
              action={<SettingValue>{savedZdr ? 'On' : 'Off'}</SettingValue>}
            />
          </>
        )}
        {mayEdit ? <>
        <SettingsRow
          title="Allowed websites"
          // Text walls round 3: a short instruction on screen, the rest in the (i).
          tag="One per line. Empty allows any site."
          purpose="Only these websites are read, one per line. Leave empty to allow any public website."
        >
          <label className="block">
            <span className="sr-only">Allowed websites, one per line</span>
            <textarea
              // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
              className="w-full min-h-[88px] rounded-sm border border-edge bg-surface-raised px-2 py-1.5 font-mono text-sm outline-none focus:border-accent"
              value={domains}
              onChange={(e) => setDomainsDraft(e.target.value)}
              placeholder={'e.g. github.com\nstackoverflow.com\nreact.dev'}
            />
          </label>
          <SettingsChangeHint current={domains} saved={savedDomains} />
        </SettingsRow>

        <SettingsRow
          title="Pages per lookup"
          tag="Lower costs less"
          purpose="The most pages one lookup may read. Lower keeps costs down; higher finds more."
        >
          <div className="flex items-center gap-3">
            <input
              type="range"
              min="1"
              max="50"
              step="1"
              aria-label="Pages per lookup"
              className="min-w-0 flex-1 accent-brand"
              value={pages}
              onChange={(e) => setPagesDraft(parseInt(e.target.value, 10))}
            />
            <span className="flex shrink-0 items-center gap-1 text-sm text-fg-secondary">
              <span className="font-medium text-fg tabular-nums">{pages}</span> {pages === 1 ? 'page' : 'pages'}
              <ConfigHelp helpId="settings.firecrawl.max_pages_per_call" />
            </span>
          </div>
          <SettingsChangeHint current={pages} saved={savedPages} kind="number" />
        </SettingsRow>

        <SettingsRow
          title="Zero data retention"
          tag="Needs a Firecrawl plan that offers it"
          purpose="Ask Firecrawl to keep nothing from each request. Needs a Firecrawl plan with zero data retention; without it, Firecrawl refuses the request."
          action={
            <Toggle
              ariaLabel="Ask Firecrawl to keep nothing"
              checked={zdr}
              onChange={(v) => setZdrDraft(v)}
            />
          }
          below={feedback ? <ResultChip tone={feedback.ok ? 'success' : 'error'}>{feedback.message}</ResultChip> : undefined}
        />
        </> : null}
      </SettingsList>

      {mayEdit ? (
        <SettingsFormFooter
          dirty={dirty}
          saving={pending}
          changeCount={changeCount}
          onSave={() => void save()}
          onDiscard={resetDraft}
          saveLabel="Save changes"
        />
      ) : null}
    </>
  );
}
