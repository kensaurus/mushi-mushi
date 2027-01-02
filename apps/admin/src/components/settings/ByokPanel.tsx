/**
 * FILE: apps/admin/src/components/settings/ByokPanel.tsx
 * PURPOSE: Settings → AI keys (ADR 0147). One table: a row per saved key (its
 *          name and where it applies, its state, what was used in 30 days, when
 *          it was last used) and one ⋯ with everything a key can do. Keys of one
 *          service sit together, the service with a problem first; a service with
 *          no key is a row with "Add key". What a menu item opens (details, the
 *          expiry date, where the key is used, a Cursor key's spend plan) opens
 *          under its row. At most one alert stands above the table. Several keys
 *          per service form a pool: when one runs out, the next is tried.
 *
 *          Under it, "How AI runs": Run AI on, where a Cursor key stops, review
 *          changes and AI privacy.
 *
 *          Every status comes from keyStatus.ts, the same rules the page
 *          banner and the tab badge use.
 */

import { Fragment, useState, type ReactNode } from 'react';
import { apiFetch } from '../../lib/supabase';
import { Btn, Card, InfoHint, Input, ResultChip, SecretInput, SegmentedControl, SelectField } from '../ui';
import { PageLoadError } from '../PageLoadError';
import { ConfigHelp } from '../ConfigHelp';
import { PanelSkeleton } from '../skeletons/PanelSkeleton';
import { ConfirmDialog } from '../ConfirmDialog';
import { isByokLocked, useEntitlements } from '../../lib/useEntitlements';
import { mayManageActiveOrg } from '../../lib/orgPermissions';
import { UpgradePrompt } from '../billing/UpgradePrompt';
import { LINK_ACCENT } from '../../lib/chipTone';
import { prepareByokSecret } from '../../lib/byokKeyRules';
import { describeByokError, describeByokTestResult } from '../../lib/byokErrors';
import {
  defaultAddScope,
  isSharedKey,
  isUniversalKey,
  myAppsPhrase,
  scopeChipLabel,
  type KeyScope,
  type KeySharing,
  type KeyUniversal,
  type PoolKey,
  type PoolTestStatus,
} from './byokPool';
import { useByokPool } from './ByokPoolContext';
import { usePageData } from '../../lib/usePageData';
import { creditsLine, spendLine, type ByokCreditsResponse } from './byokCredits';
import { duplicateKeyCopies, isLegacyKey, isReplacedKeyView, keyStatusView, type KeyStatusView, type LegacyKey, type ManagedKey } from './keyStatus';
import { keyAlert, keyName, keyNote, orderProviders, providerShortName } from './keyRowFacts';
import { KeyFacts, StateCell, UsedCell } from './KeyCells';
import { SettingsList } from './SettingsRow';
import { StatusBannerShell } from '../StatusBannerShell';
import { SpendDownSection, useSpendDown } from './SpendDownSection';
import { ReviewFollowupsSection } from './ReviewFollowupsSection';
import { AiProviderSection, type AiProvider } from './AiProviderSection';
import { AiPrivacySection } from './AiPrivacySection';
import { SupabaseTokenReuse } from './SupabaseTokenReuse';
import { MoreActionsMenu, type MoreAction } from '../signal/MoreActionsMenu';
import { CursorReachLine } from './CursorReachLine';
import { BrandIcon } from '../ui/BrandIcon';
import { panelIcon } from '../ui/titleIcons';
import { CursorCapsRow, MeterReasonForm, type UsagePatch } from './CursorUsageLine';
import { consoleDate } from '../../lib/format';
import { relativeTime } from '../../lib/setupGuideSteps';
import { keyCopiesSentence, orgAiKeysPath, type KeyCopies } from '../../lib/orgAiKeys';
import { ResponsiveTable } from '../ResponsiveTable'

/** Providers whose key may carry its own server address (byok_keys.base_url). */
function hasBaseUrl(provider: string): boolean {
  return provider === 'openai' || provider === 'firecrawl';
}

/** What a self-hosted Firecrawl can and cannot do, in the key form (web-fetch-provider.ts on the server). */
const FIRECRAWL_SERVER_HELP =
  'Leave empty for Firecrawl cloud. A self-hosted Firecrawl reads and maps pages but cannot take screenshots; Screens uses your own computer for those. Use its https address on the standard port, reachable from the internet.';

interface ProviderMeta {
  name: string;
  /** One line: what Mushi uses this provider for. */
  purpose: string;
  placeholder: string;
  consoleUrl: string;
  /** With no key, what happens instead, behind the row's (i). */
  emptyHint: string;
  /** The same in a few words on the row, where it costs something to leave the key out. */
  emptyNote?: string;
  /** Extra setup steps shown in the add form. */
  guidance?: string;
}

/**
 * What a key does under the "Run AI on" choice, in its details. With OpenAI chosen the
 * cards still said Claude "drafts the fix" and OpenAI was the "backup",
 * right under "No Claude key is used" (journey walk, 2026-11-28).
 * @internal Exported for tests.
 */
export function providerPurpose(provider: string, aiProvider: AiProvider | null): string | undefined {
  if (aiProvider === 'openai') {
    if (provider === 'anthropic') return 'Not used while "Run AI on" is OpenAI. Kept for when you switch back to Claude.';
    if (provider === 'openai') return 'Runs every AI step: sorting, the diagnosis, fixes and reviews. Also search embeddings and speech-to-text for voice reports.';
  }
  return PROVIDER_META[provider]?.purpose;
}

const PROVIDER_META: Record<string, ProviderMeta> = {
  anthropic: {
    name: 'Anthropic (Claude)',
    purpose: 'Reads each bug report, writes the diagnosis, and drafts the fix.',
    placeholder: 'sk-ant-api03-…',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    emptyHint: "Without one, Mushi Mushi uses its shared key.",
    emptyNote: "Uses Mushi Mushi's shared key",
  },
  openai: {
    name: 'OpenAI',
    purpose: 'Backup when Anthropic is unavailable, search embeddings, and speech-to-text for voice reports.',
    placeholder: 'sk-proj-…',
    consoleUrl: 'https://platform.openai.com/api-keys',
    emptyHint: "Without one, the server's shared key is used, if it has one.",
  },
  openrouter: {
    name: 'OpenRouter',
    purpose: 'One key for many models. Used as a backup after your OpenAI keys (not for speech-to-text or fine-tuning).',
    placeholder: 'sk-or-v1-…',
    consoleUrl: 'https://openrouter.ai/settings/keys',
    emptyHint: "Optional.",
  },
  cursor: {
    name: 'Cursor cloud agent',
    purpose: 'Lets Mushi Mushi hand a fix to a Cursor cloud agent, which opens a pull request.',
    placeholder: 'crsr_…',
    consoleUrl: 'https://cursor.com/dashboard/integrations',
    emptyHint: "Without one, fixes cannot go to Cursor.",
    emptyNote: 'Fixes cannot go to Cursor',
  },
  firecrawl: {
    name: 'Firecrawl',
    purpose: 'Reads public web pages, such as library docs, while diagnosing and mapping your app.',
    placeholder: 'fc-…',
    consoleUrl: 'https://www.firecrawl.dev/app/api-keys',
    emptyHint: "Without one, the server's shared key is used, if it has one.",
  },
  browserbase: {
    name: 'Browserbase',
    purpose: 'Runs your scheduled browser tests in a cloud browser on your own account.',
    placeholder: 'bb-…',
    consoleUrl: 'https://www.browserbase.com/settings',
    emptyHint: "Without one, the server's shared account is used, if it has one.",
  },
  supabase: {
    name: 'Supabase (read-only)',
    purpose: "Lets diagnoses read your app's database structure, advisors, functions and logs. Mushi Mushi never writes to it.",
    placeholder: 'sbp_…',
    consoleUrl: 'https://supabase.com/dashboard/account/tokens',
    emptyHint: "Without one, diagnoses cannot see your database.",
    emptyNote: 'Diagnoses miss your database',
    guidance:
      'Create a scoped token: this one project only; Database, Edge Functions, Advisors and Logs set to Read and nothing else; with an expiry date (copy that date into "Expires on" below). Save the project ref under General first, because the token is checked against it.',
  },
};

/**
 * Two to four words per service, under the name of one with no key; the full purpose sits in the (i)
 * beside it. Seven one-line purposes made this tab a wall (text walls round 3, owner 2026-12-15).
 */
function providerTag(provider: string, aiProvider: AiProvider | null): string | undefined {
  if (aiProvider === 'openai' && provider === 'anthropic') return 'Not used on OpenAI';
  if (aiProvider === 'openai' && provider === 'openai') return 'Runs every AI step';
  return PROVIDER_TAG[provider];
}

const PROVIDER_TAG: Record<string, string> = {
  anthropic: 'Diagnosis and fixes',
  openai: 'Backup, search, voice',
  openrouter: 'Many-model backup',
  cursor: 'Fixes as Cursor PRs',
  firecrawl: 'Reads web pages',
  browserbase: 'Cloud browser tests',
  supabase: 'Reads your database',
};

// Kept on one line: byok-lifecycle-contract.test.ts asserts the provider order.
// prettier-ignore
const DISPLAY_PROVIDERS = ['anthropic', 'openai', 'openrouter', 'cursor', 'firecrawl', 'browserbase', 'supabase'] as const;
/** A service's logo, then what names its row. The logo's slot is one width, so every name starts at the same place. */
function ServiceCell({ provider, children }: { provider: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2.5">
      <BrandIcon brand={provider} size={20} decorative className="text-fg" />
      <span className="min-w-0 flex-1">{children}</span>
    </span>
  );
}

/** Providers whose 30-day AI calls for this app the credits read reports (spend30d). */
const SPEND_PROVIDERS: ReadonlySet<string> = new Set(['anthropic', 'openai', 'openrouter']);

type ValidationReply =
  | {
      validation?: { status?: PoolTestStatus; detail?: string; latencyMs?: number | null };
      /** The pooled copy of the legacy key validated, so the legacy slot was cleared. */
      legacyRetired?: boolean;
      /** A working pooled key now shadows a different legacy key. */
      legacySuperseded?: boolean;
      /** The key saved but its expiry date did not. */
      expiryWarning?: string;
    }
  | undefined;

/**
 * Feedback shown beside what caused it: a key row (`scope` = key id) or a
 * provider row (`scope` = `provider:<slug>`), never a chip at the top.
 */
interface Notice {
  scope: string;
  ok: boolean;
  message: string;
}

/** What normalization stripped, e.g. "We removed OPENAI_API_KEY= from what you pasted." */
function RemovedHint({ removed }: { removed: string[] }) {
  return (
    <p className="text-xs text-fg-faint">
      We removed{' '}
      {removed.map((part, i) => (
        <span key={part}>
          {i > 0 && ' and '}
          {part.endsWith('=') ? <code className="text-fg-secondary">{part}</code> : part}
        </span>
      ))}{' '}
      from what you pasted.
    </p>
  );
}

/** The probe's own reason, so "set the project ref first" reaches the owner. */
function quarantinedMessage(data: ValidationReply, fallback: string): string {
  const detail = data?.validation?.detail?.trim();
  return detail ? `${fallback} ${detail}` : fallback;
}

/** "all 9 apps in kenji", or "every app in kenji" when there is just this one. */
function appsPhrase(sharing: KeySharing): string {
  return sharing.appCount > 1
    ? `all ${sharing.appCount} apps in ${sharing.organizationName}`
    : `every app in ${sharing.organizationName}, including ones you add later`;
}

function sharedWithText(sharing: KeySharing): string {
  return `It is used by ${appsPhrase(sharing)}.`;
}

/** Where a key with this scope is used, as one sentence. */
function scopeReach(scope: KeyScope, sharing: KeySharing | null, universal: KeyUniversal | null): string {
  if (scope === 'universal') return `It is used by ${myAppsPhrase(universal)}.`;
  if (scope === 'organization' && sharing) return sharedWithText(sharing);
  return 'Only this app uses it.';
}

/** The one line under the scope picker: the order each app tries its keys in (ADR 0031). */
const RESOLUTION_ORDER_HINT =
  "Each app tries its own key first, then its organization's, then an all-apps key, then Mushi Mushi's own.";

/**
 * The scopes this user can pick for a key here: "All my apps" when they own
 * this app's organization, "This organization" for owners and admins, and
 * always "This app only". The current scope stays listed.
 */
function scopeOptions(
  sharing: KeySharing | null,
  universal: KeyUniversal | null,
  current?: KeyScope,
  /** For an existing key: whether the user added it. Only then can it become theirs for all apps. */
  addedByMe = true,
): Array<{ id: KeyScope; label: string }> {
  const out: Array<{ id: KeyScope; label: string }> = [];
  if ((universal?.canAdd && addedByMe) || current === 'universal') out.push({ id: 'universal', label: 'All my apps' });
  if (sharing?.canManage || current === 'organization') out.push({ id: 'organization', label: 'This organization' });
  out.push({ id: 'project', label: 'This app only' });
  return out;
}

function formatDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return consoleDate(at);
}

/** What a ⋯ item opened under a key's row. */
type OpenPanel = 'details' | 'scope' | 'expiry' | 'meter' | 'spend';

/** The ⋯'s "Where it stops…" goes to the key's two percents in "How AI runs". */
function focusCaps(keyId: string) {
  const line = document.querySelector<HTMLElement>(`#cursor-caps [data-key-id="${keyId}"]`);
  line?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  line?.querySelector('input')?.focus({ preventScroll: true });
}

// A cell with nothing to say ("—") takes no room on a phone.
const CELL = 'px-4 py-2 first:pl-0 last:pr-0 align-middle max-lg:block max-lg:min-w-0 max-lg:p-0! max-lg:has-[[data-nothing]]:hidden';
const HEAD = 'px-4 py-1.5 first:pl-0 last:pr-0 text-2xs font-semibold text-fg-secondary';
// Below 1024 px (a phone, or a tablet beside the menu): the name, then its state, use and last use on one line that wraps; the ⋯ or the button at the right.
const ROW = 'border-t border-rule-subtle max-lg:relative max-lg:flex max-lg:flex-wrap max-lg:items-center max-lg:gap-x-4 max-lg:gap-y-1 max-lg:py-3 phone:px-4';

export function ByokPanel() {
  const entitlements = useEntitlements();
  const byokLocked = isByokLocked(entitlements);
  // A viewer reads which keys are saved and how they do; adding, testing and changing them is not offered.
  const mayEdit = entitlements.canEditProject;
  // The saved "Run AI on" choice, so each key card says what it does under it.
  const [aiProvider, setAiProvider] = useState<AiProvider | null>(null);
  const pool = useByokPool(!byokLocked);
  // Free reads: the provider's own balance where it publishes one, and what
  // Mushi recorded spending through each provider in the last 30 days.
  const credits = usePageData<ByokCreditsResponse>(byokLocked ? null : '/v1/admin/byok/credits');

  const [addProvider, setAddProvider] = useState<string | null>(null);
  // Opened from a service's row, the form stands under it; from "Add a key", at the top, where the service is picked.
  const [addAt, setAddAt] = useState<'row' | 'top'>('row');
  const [newKeyVal, setNewKeyVal] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newExpiry, setNewExpiry] = useState('');
  const [adding, setAdding] = useState(false);
  // Add-form errors, each shown where it belongs: under the key field, under
  // the base URL field, or beside the Save button.
  const [keyTouched, setKeyTouched] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ManagedKey | null>(null);
  const [disableTarget, setDisableTarget] = useState<PoolKey | null>(null);
  // Moving a key changes which key other apps bill to: confirmed first.
  const [moveTarget, setMoveTarget] = useState<{ key: PoolKey; scope: KeyScope } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [togglePending, setTogglePending] = useState<string | null>(null);
  const [testPending, setTestPending] = useState<string | null>(null);
  const [expiryValue, setExpiryValue] = useState('');
  const [expirySaving, setExpirySaving] = useState(false);
  const [meterSaving, setMeterSaving] = useState<string | null>(null);
  // Null = the default for the provider: "All my apps" where the user may
  // add one (ADR 0031), else "This organization", else this app.
  const [newScope, setNewScope] = useState<KeyScope | null>(null);
  const [scopePending, setScopePending] = useState<string | null>(null);
  // One key's panel at a time, under its row.
  const [panel, setPanel] = useState<{ id: string; kind: OpenPanel } | null>(null);
  const openPanel = (id: string, kind: OpenPanel) => setPanel(panel?.id === id && panel.kind === kind ? null : { id, kind });

  const cursorToken = (pool.data?.keys ?? []).filter((k) => k.provider_slug === 'cursor').map((k) => k.id).join(',');
  const spendDown = useSpendDown(cursorToken || null);

  const reload = pool.reload;
  const sharing = pool.data?.sharing ?? null;
  const universal = pool.data?.universal ?? null;

  /** The scope the add form sends for this provider, never one the user may not pick. */
  function formScope(provider: string): KeyScope {
    const picked = newScope ?? defaultAddScope(provider, universal, sharing);
    if (provider === 'supabase') return 'project';
    return scopeOptions(sharing, universal).some((o) => o.id === picked) ? picked : 'project';
  }

  function resetAddForm() {
    setNewKeyVal('');
    setNewKeyLabel('');
    setNewBaseUrl('');
    setNewExpiry('');
    setKeyTouched(false);
    setKeyError(null);
    setBaseUrlError(null);
    setFormError(null);
    setNewScope(null);
  }

  function openAddForm(provider: string, at: 'row' | 'top' = 'row') {
    resetAddForm();
    setAddProvider(addProvider === provider && addAt === at ? null : provider);
    setAddAt(at);
  }

  /** Opens the form under the service's row and brings it into view. */
  function showAddForm(provider: string) {
    if (addProvider !== provider || addAt !== 'row') openAddForm(provider);
    document.getElementById(`key-${provider}`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  async function addKey(provider: string) {
    // Same normalization and format rules the server applies, so a wrong
    // or malformed paste is caught here with the same wording, before any
    // request is sent.
    const prepared = prepareByokSecret(provider, newKeyVal, {
      baseUrl: hasBaseUrl(provider) ? newBaseUrl : null,
    });
    setKeyTouched(true);
    setFormError(null);
    setBaseUrlError(null);
    if (!prepared.ok) {
      setKeyError(prepared.message);
      return;
    }
    setKeyError(null);
    setAdding(true);
    const scope = formScope(provider);
    const res = await apiFetch('/v1/admin/byok/keys', {
      method: 'POST',
      body: JSON.stringify({
        provider,
        key: prepared.value,
        label: newKeyLabel.trim() || null,
        baseUrl: hasBaseUrl(provider) ? newBaseUrl.trim() || undefined : undefined,
        expiresAt: newExpiry || undefined,
        scope,
      }),
    });
    setAdding(false);
    if (res.ok) {
      const data = res.data as ValidationReply;
      const validated = data?.validation?.status === 'ok';
      const base = validated
        ? data?.legacyRetired
          ? 'Key checked and in use. It was the same as your old key, so the old copy was removed.'
          : data?.legacySuperseded
            ? 'Key checked and in use. Your old key is no longer needed; remove it below.'
            : 'Key checked and in use.'
        : quarantinedMessage(data, "Key saved, but the provider didn't accept it, so Mushi Mushi won't use it yet.");
      const where = scope !== 'project' && validated ? ` ${scopeReach(scope, sharing, universal)}` : '';
      setNotice({
        scope: `provider:${provider}`,
        ok: validated && !data?.expiryWarning,
        message: `${base}${where}${data?.expiryWarning ? ` ${data.expiryWarning}` : ''}`,
      });
      resetAddForm();
      setAddProvider(null);
      reload();
    } else {
      const view = describeByokError(res.error, 'The key was not added. Retry in a moment.');
      if (view.where === 'key') setKeyError(view.message);
      else if (view.where === 'baseUrl') setBaseUrlError(view.message);
      else setFormError(view.message);
    }
  }

  async function confirmRemove() {
    if (!removeTarget) return;
    setRemoving(true);
    const res = await apiFetch<{ alsoSavedIn?: KeyCopies }>(
      isLegacyKey(removeTarget)
        ? `/v1/admin/byok/${removeTarget.provider_slug}`
        : `/v1/admin/byok/keys/${removeTarget.id}`,
      { method: 'DELETE' },
    );
    setRemoving(false);
    setRemoveTarget(null);
    if (res.ok) {
      // The same key may still be saved in another organization (lead, 2026-12-05): say where.
      const copies = keyCopiesSentence(res.data?.alsoSavedIn);
      setNotice({
        scope: `provider:${removeTarget.provider_slug}`,
        ok: true,
        message: [isLegacyKey(removeTarget) ? 'Old key removed.' : 'Key removed.', copies].filter(Boolean).join(' '),
      });
      reload();
    } else {
      setNotice({
        scope: removeTarget.id,
        ok: false,
        message: describeByokError(res.error, 'The key was not removed. Retry in a moment.').message,
      });
    }
  }

  async function toggleKey(key: PoolKey) {
    setTogglePending(key.id);
    const newStatus = key.status === 'active' ? 'disabled' : 'active';
    const res = await apiFetch(`/v1/admin/byok/keys/${key.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus }),
    });
    setTogglePending(null);
    if (!res.ok) {
      setNotice({
        scope: key.id,
        ok: false,
        message: describeByokError(res.error, 'The key was not updated. Retry in a moment.').message,
      });
    }
    reload();
  }

  /** Change where a key is used: all my apps, this organization, or this app (ADR 0023, ADR 0031). */
  async function moveKey(key: PoolKey, scope: KeyScope) {
    setScopePending(key.id);
    const res = await apiFetch(`/v1/admin/byok/keys/${key.id}/scope`, {
      method: 'PATCH',
      body: JSON.stringify({ scope }),
    });
    setScopePending(null);
    setNotice({
      scope: key.id,
      ok: res.ok,
      message: res.ok
        ? `Done. ${scopeReach(scope, sharing, universal)}`
        : describeByokError(res.error, 'The key was not moved. Retry in a moment.').message,
    });
    reload();
  }

  // ADR 0109: a Cursor key's usage meter (opt-in, with a reason) and where new fixes stop using it.
  async function saveUsage(key: PoolKey, patch: UsagePatch) {
    setMeterSaving(key.id);
    const res = await apiFetch(`/v1/admin/byok/keys/${key.id}/usage-meter`, { method: 'PUT', body: JSON.stringify(patch) });
    setMeterSaving(null);
    if (res.ok) setPanel(null);
    setNotice({
      scope: key.id,
      ok: res.ok,
      message: res.ok
        ? patch.on === true
          ? 'Saved. Mushi Mushi reads its usage within 10 minutes; your reason is in the audit log.'
          : patch.on === false
            ? 'Saved. Its usage is no longer read; new fixes try keys with a reading first.'
            : 'Saved. New fixes stop using this key at those percents.'
        : describeByokError(res.error, 'Not saved. Retry in a moment.').message,
    });
    reload();
  }

  async function saveExpiry(key: PoolKey, value: string) {
    setExpirySaving(true);
    const res = await apiFetch(`/v1/admin/byok/keys/${key.id}/expiry`, {
      method: 'PUT',
      body: JSON.stringify({ expiresAt: value || null }),
    });
    setExpirySaving(false);
    if (res.ok) {
      setPanel(null);
      setNotice({
        scope: key.id,
        ok: true,
        message: value ? 'Expiry date saved. Mushi Mushi will warn you a week before.' : 'Expiry date removed.',
      });
      reload();
    } else {
      setNotice({
        scope: key.id,
        ok: false,
        message: describeByokError(res.error, 'The expiry date was not saved. Retry in a moment.').message,
      });
    }
  }

  async function testKey(key: ManagedKey) {
    // Test is disabled while the check runs, and a disabled button drops keyboard focus to the
    // page. Put it back afterwards so the key can be tested again from the keyboard, unless the
    // user has moved focus somewhere else meanwhile.
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      await runKeyTest(key);
    } finally {
      requestAnimationFrame(() => {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (trigger?.isConnected && lost) trigger.focus();
      });
    }
  }

  async function runKeyTest(key: ManagedKey) {
    setTestPending(key.id);
    setNotice(null);
    const name = PROVIDER_META[key.provider_slug]?.name ?? key.provider_slug;
    if (isLegacyKey(key)) {
      const res = await apiFetch<{ status: PoolTestStatus; detail: string; latencyMs: number }>(
        `/v1/admin/byok/${key.provider_slug}/test`,
        { method: 'POST' },
      );
      setTestPending(null);
      if (res.ok && res.data) {
        const described = describeByokTestResult(res.data, name);
        setNotice({ scope: key.id, ok: described.ok, message: described.message });
      } else {
        setNotice({
          scope: key.id,
          ok: false,
          message: describeByokError(res.error, 'The test did not run. Retry in a moment.').message,
        });
      }
      reload();
      return;
    }

    const res = await apiFetch(`/v1/admin/byok/keys/${key.id}/test`, { method: 'POST' });
    setTestPending(null);
    if (res.ok) {
      const data = res.data as ValidationReply;
      const described = describeByokTestResult(
        {
          status: data?.validation?.status,
          detail: data?.validation?.detail,
          latencyMs: data?.validation?.latencyMs,
        },
        name,
      );
      setNotice({
        scope: key.id,
        ok: described.ok,
        // A failed test takes the key out of rotation (auth_failed,
        // quota_exhausted or pending_validation), so say so.
        message: !described.ok
          ? `${described.message} Mushi Mushi won't use this key until a test passes.`
          : data?.legacySuperseded
            ? `${described.message} Your old key is no longer needed; remove it below.`
            : described.message,
      });
    } else {
      setNotice({
        scope: key.id,
        ok: false,
        message: describeByokError(res.error, 'The test did not run. Retry in a moment.').message,
      });
    }
    reload();
  }

  if (byokLocked) {
    return (
      <SettingsList title="AI keys">
        <div className="py-3">
          <UpgradePrompt flag="byok" currentPlan={entitlements.planName} />
        </div>
      </SettingsList>
    );
  }

  if (entitlements.loading || pool.loading) return <PanelSkeleton rows={7} label="Loading your keys" />;
  if (pool.error)
    return <PageLoadError resource="your keys" error={pool.error} onRetry={reload} />;

  const now = Date.now();
  const allKeys = pool.data?.keys ?? [];
  const legacyKeys = pool.data?.legacyKeys ?? [];
  const duplicates = duplicateKeyCopies([...allKeys, ...legacyKeys]);
  const noKeys = allKeys.length + legacyKeys.length === 0;
  // undefined while it loads, null when it could not be read: the cell never shows either as $0.
  const spend30d = credits.data ? (Array.isArray(credits.data.spend30d) ? credits.data.spend30d : undefined) : credits.error ? null : undefined;
  // Whether this app ran a call on its own keys for the provider in the last
  // 30 days (the same numbers as the Used column). A shared key's "last used"
  // is any app's, so without this the row said "last used 12h ago" beside
  // "No AI calls from this app" (round-3 review 2026-11-19).
  const usedHere = (provider: string): boolean | undefined => {
    if (!Array.isArray(spend30d) || !SPEND_PROVIDERS.has(provider)) return undefined;
    return (spend30d.find((s) => s.provider === provider)?.byokCalls ?? 0) > 0;
  };
  const viewOf = (k: ManagedKey): KeyStatusView =>
    keyStatusView(k, { pool: allKeys, providerName: PROVIDER_META[k.provider_slug]?.name, usedHere: usedHere(k.provider_slug) });

  /** A service's keys: one that stopped first, then the order Mushi tries them, the old single key last. */
  const stopped = (k: ManagedKey): number => {
    const v = viewOf(k);
    return v.state === 'attention' && !isReplacedKeyView(v) ? 0 : 1;
  };
  const keysOf = (provider: string): ManagedKey[] => [
    ...allKeys
      .filter((k) => k.provider_slug === provider)
      .sort((a, b) => stopped(a) - stopped(b) || a.priority - b.priority || a.created_at.localeCompare(b.created_at)),
    ...legacyKeys.filter((k: LegacyKey) => k.provider_slug === provider),
  ];
  const cursorKeys = keysOf('cursor').filter((k): k is PoolKey => !isLegacyKey(k));

  // An organization key changes every app in it: owners and admins manage
  // it. A universal key changes every app of its owner: only they do.
  const readOnlyKey = (k: ManagedKey): boolean => {
    if (!mayEdit) return true;
    if (isLegacyKey(k)) return false;
    return (k.scope === 'organization' && !sharing?.canManage) || (k.scope === 'universal' && !k.ownedByMe);
  };

  const rows = DISPLAY_PROVIDERS.flatMap((p) => keysOf(p)).map((key) => ({ key, view: viewOf(key) }));
  const alert = keyAlert(rows, now);
  const alertKey = alert ? rows.find((r) => r.key.id === alert.keyId)?.key : undefined;
  // A service with a problem first, then the ones in use, then the ones with no key.
  const providers = orderProviders(DISPLAY_PROVIDERS, (p) => {
    const own = rows.filter((r) => r.key.provider_slug === p);
    if (own.length === 0) return 2;
    return own.some((r) => !isReplacedKeyView(r.view) && (r.view.state === 'attention' || r.view.state === 'expiring')) ? 0 : 1;
  });

  const noticeHere = (scope: string) =>
    notice?.scope === scope ? (
      <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>
    ) : null;

  /** What one key has left, where its service reports it. */
  const creditsOf = (k: ManagedKey) => credits.data?.keys?.find((c) => c.id === k.id)?.credits;
  /** Said once per service: two copies of one key printed "OpenAI has no API for the remaining balance …" twice (live walk 2026-12-05). */
  const saysBalance = (k: ManagedKey): boolean => {
    const mine = creditsOf(k);
    if (!mine) return false;
    const text = creditsLine(mine).text;
    const first = keysOf(k.provider_slug).find((x) => {
      const c = creditsOf(x);
      return c != null && creditsLine(c).text === text;
    });
    return first?.id === k.id;
  };

  // Plain functions, not components: a component defined in render would
  // remount on every keystroke and drop focus from the field.
  /** A row under a key or a service: what a menu item opened, the add form, or a result. */
  function underRow(id: string, body: ReactNode) {
    return (
      <tr key={id} className="max-lg:block" data-testid="byok-under-row">
        <td colSpan={5} className="pt-1 pb-4 max-lg:block phone:px-4">
          <div className="space-y-3">{body}</div>
        </td>
      </tr>
    );
  }

  /** Why someone may not change this key, and what they can do. */
  function readOnlyWhy(k: PoolKey): string {
    if (!mayEdit && (k.scope ?? 'project') === 'project') return 'Everyone on your team except viewers.';
    if (k.scope !== 'universal') return 'Shared by your organization. An owner or admin can change or remove it.';
    return k.movableByMe
      ? 'You added this key on a test account. Move it to this workspace to manage it here.'
      : "Another owner's key for all of their apps. Only they can change or remove it.";
  }

  function panelBody(k: ManagedKey, kind: OpenPanel): ReactNode {
    const poolKey = isLegacyKey(k) ? null : k;
    const readOnly = readOnlyKey(k);
    if (kind === 'spend' && poolKey) {
      return <SpendDownSection canManageShared={Boolean(sharing?.canManage)} canManageApp={mayManageActiveOrg(entitlements.projectRole)} status={spendDown} keyId={poolKey.id} />;
    }
    if (kind === 'meter' && poolKey) {
      return <MeterReasonForm saving={meterSaving === poolKey.id} onSave={(patch) => void saveUsage(poolKey, patch)} onCancel={() => setPanel(null)} />;
    }
    if (kind === 'expiry' && poolKey) {
      return (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveExpiry(poolKey, expiryValue);
          }}
        >
          <Input label="Expires on" type="date" value={expiryValue} onChange={(e) => setExpiryValue(e.target.value)} />
          <Btn kind="save" type="submit" size="sm" loading={expirySaving}>
            Save date
          </Btn>
          <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={() => setPanel(null)}>
            Cancel
          </Btn>
        </form>
      );
    }
    if (kind === 'scope' && poolKey) {
      const keyScope: KeyScope = poolKey.scope ?? 'project';
      return (
        <div className="space-y-1">
          <SegmentedControl
            ariaLabel={`Where ${keyName(k)} is used`}
            wrap
            className="inline-flex"
            value={keyScope}
            options={scopeOptions(sharing, universal, keyScope, poolKey.addedByMe === true)}
            onChange={(next) => {
              if (next !== keyScope && scopePending !== poolKey.id) setMoveTarget({ key: poolKey, scope: next });
            }}
          />
          <div className="max-w-md text-xs text-fg-faint">{RESOLUTION_ORDER_HINT}</div>
        </div>
      );
    }
    const first = duplicates.get(k.id);
    const balance = creditsOf(k);
    const spend = Array.isArray(spend30d) && SPEND_PROVIDERS.has(k.provider_slug) ? spend30d.find((s) => s.provider === k.provider_slug) : undefined;
    return (
      <>
        <KeyFacts
          facts={[
            ['Status', viewOf(k).detail],
            ['Key', <code key="hint">{k.key_hint ?? '…****'}</code>],
            ['What it does', providerPurpose(k.provider_slug, aiProvider)],
            first ? ['Saved twice', `Also ${isLegacyKey(first) ? 'as an old single key' : `for ${scopeChipLabel(first, sharing)}`}. Remove one.`] : null,
            poolKey?.scope === 'universal' && poolKey.ownedByMe && poolKey.servesThisApp === false
              ? ['Where', 'Not used in this app: your all-apps keys serve the organizations you own.']
              : null,
            poolKey?.provider_slug === 'cursor' && poolKey.repoReach
              ? ['Repos', <CursorReachLine key="reach" reach={poolKey.repoReach} checking={testPending === poolKey.id} onCheckAgain={() => void testKey(k)} />]
              : null,
            // A Cursor key's usage is its meter; "Cursor does not report usage" beside it contradicted it.
            balance && !(k.provider_slug === 'cursor' && balance.kind === 'unavailable') ? ['Balance', creditsLine(balance).text] : null,
            spend ? ['Used', spendLine(spend)] : null,
            ['Added', k.created_at ? formatDay(k.created_at) : 'Before key history'],
            ['Expires', poolKey ? formatDay(poolKey.expires_at) : null],
            ['Endpoint', k.base_url ? <code key="url" className="break-all">{k.base_url}</code> : null],
            readOnly && poolKey ? ['Who can change it', readOnlyWhy(poolKey)] : null,
          ]}
        />
        {/* Lead 2026-12-05: an owner or admin removes another owner's key once it stops working,
            on the organization's AI keys page (Mushi tests it there first). */}
        {readOnly && poolKey?.scope === 'universal' && !poolKey.movableByMe && sharing?.canManage && sharing.organizationId && (
          <Btn kind="open" size="sm" variant="link" to={orgAiKeysPath(sharing.organizationId)} data-testid="byok-org-keys-link">
            It no longer works? Remove it in {sharing.organizationName}&apos;s AI keys
          </Btn>
        )}
      </>
    );
  }

  /** The one button a row shows beside its ⋯: what its state asks for, unless the alert above already offers it. */
  function rowButton(k: ManagedKey, view: KeyStatusView): ReactNode {
    const name = keyName(k);
    if (alert?.keyId === k.id || !mayEdit) return null;
    if (view.action === 'replace' || view.action === 'add_backup') {
      return (
        <Btn kind="save" glyph="key" size="sm" variant="ghost" type="button" onClick={() => showAddForm(k.provider_slug)}>
          <span className="whitespace-nowrap">{view.action === 'replace' ? 'Replace key' : 'Add backup'}</span>
        </Btn>
      );
    }
    if (readOnlyKey(k)) return null;
    if (view.action === 'remove' || (duplicates.has(k.id) && view.state === 'working')) {
      return (
        <Btn kind="destructive" size="sm" variant="ghost" type="button" aria-label={`Remove ${name}`} onClick={() => setRemoveTarget(k)}>
          Remove
        </Btn>
      );
    }
    // Turning a working key off changes which key the pipeline uses, so it is
    // confirmed; turning one on is not. A key that never passed cannot be
    // turned on: its button is Test, never a disabled "Test first".
    if (view.action === 'enable' && !isLegacyKey(k) && k.test_status === 'ok') {
      return (
        <Btn kind="save" size="sm" variant="ghost" type="button" aria-label={`Turn on ${name}`} loading={togglePending === k.id} onClick={() => void toggleKey(k)}>
          Turn on
        </Btn>
      );
    }
    if (view.action === 'test') {
      return (
        <Btn kind="run" size="sm" variant="ghost" type="button" aria-label={`Test ${name}`} loading={testPending === k.id} onClick={() => void testKey(k)}>
          Test
        </Btn>
      );
    }
    return null;
  }

  /** Everything a key can do, behind its ⋯. */
  function rowMenu(k: ManagedKey) {
    const poolKey = isLegacyKey(k) ? null : k;
    const readOnly = readOnlyKey(k);
    const keyScope: KeyScope = poolKey?.scope ?? 'project';
    const scopes =
      poolKey && !readOnly && sharing?.canManage && poolKey.provider_slug !== 'supabase'
        ? scopeOptions(sharing, universal, keyScope, poolKey.addedByMe === true)
        : [];
    const cursorKey = poolKey?.provider_slug === 'cursor' ? poolKey : null;
    const hasPlan = cursorKey !== null && (spendDown.data?.keys ?? []).some((s) => s.id === k.id);
    const metered = cursorKey !== null && cursorKey.usageMeter !== undefined && !readOnly;
    const items: MoreAction[] = [];
    if (!readOnly) items.push({ key: 'test', label: 'Test', title: 'Check this key with the provider now', busy: testPending === k.id, onSelect: () => void testKey(k) });
    items.push({ key: 'details', label: 'Details', onSelect: () => openPanel(k.id, 'details') });
    if (mayEdit) items.push({ key: 'add', label: 'Add another key', onSelect: () => showAddForm(k.provider_slug) });
    if (scopes.length > 1) items.push({ key: 'scope', label: 'Where it is used…', testId: 'byok-scope', onSelect: () => openPanel(k.id, 'scope') });
    // "Move to this workspace" (owner, 2026-12-01): a user-level key becomes this organization's.
    if (poolKey && keyScope === 'universal' && poolKey.movableByMe && sharing?.canManage) {
      items.push({
        key: 'move',
        label: 'Move to this workspace',
        testId: 'byok-move-to-workspace',
        busy: scopePending === poolKey.id,
        onSelect: () => setMoveTarget({ key: poolKey, scope: 'organization' }),
      });
    }
    if (hasPlan) items.push({ key: 'spend', label: 'Spend plan…', onSelect: () => openPanel(k.id, 'spend') });
    if (metered && cursorKey) {
      items.push(
        cursorKey.usageMeter
          ? { key: 'meter', label: 'Stop reading its usage', testId: 'byok-cursor-usage-off', busy: meterSaving === k.id, onSelect: () => void saveUsage(cursorKey, { on: false }) }
          : { key: 'meter', label: 'Read its usage…', testId: 'byok-cursor-usage-on', onSelect: () => openPanel(k.id, 'meter') },
        { key: 'caps', label: 'Where it stops…', testId: 'byok-cursor-usage-caps', onSelect: () => focusCaps(k.id) },
      );
    }
    if (poolKey && !readOnly) {
      items.push({
        key: 'expiry',
        label: poolKey.expires_at ? 'Change expiry date…' : 'Add expiry date…',
        onSelect: () => {
          setExpiryValue(poolKey.expires_at?.slice(0, 10) ?? '');
          openPanel(k.id, 'expiry');
        },
      });
      if (poolKey.status === 'active') {
        items.push({ key: 'off', label: 'Turn off', danger: true, busy: togglePending === k.id, onSelect: () => setDisableTarget(poolKey) });
      }
    }
    if (!readOnly) items.push({ key: 'remove', label: isLegacyKey(k) ? 'Remove old key' : 'Remove', danger: true, onSelect: () => setRemoveTarget(k) });
    return <MoreActionsMenu label={keyName(k)} testId={`byok-menu-${k.id}`} actions={items} />;
  }

  function keyRow(k: ManagedKey, first: boolean) {
    const view = viewOf(k);
    const poolKey = isLegacyKey(k) ? null : k;
    const note = keyNote(k, view, {
      duplicate: duplicates.has(k.id),
      spendDown: poolKey?.provider_slug === 'cursor' ? spendDown.data?.keys?.find((s) => s.id === k.id) : undefined,
      meterRead: Boolean(poolKey?.usageMeter && poolKey.usage),
    });
    const open = panel?.id === k.id ? panel.kind : null;
    const used = relativeTime(k.last_used_at, now);
    const result = noticeHere(k.id);
    return (
      <Fragment key={k.id}>
        <tr className={ROW} data-testid="byok-key-row" data-key-id={k.id}>
          <th scope="row" className={`${CELL} text-left font-medium text-fg max-lg:basis-full max-lg:pr-12`}>
            <ServiceCell provider={k.provider_slug}>
              <span className="block truncate max-lg:whitespace-normal" title={keyName(k)}>{keyName(k)}</span>
              <span className="block text-2xs font-normal text-fg-faint" title={poolKey ? scopeChipLabel(poolKey, sharing) : undefined}>
                {poolKey ? scopeChipLabel(poolKey, null) : 'legacy credential'}
                {/* A name tells two keys apart; without one, or with the same name twice, the key's own ends do. */}
                {!k.label || isLegacyKey(k) || duplicates.has(k.id) ? <> <code>{k.key_hint ?? '…****'}</code></> : null}
              </span>
            </ServiceCell>
          </th>
          <td className={CELL}>
            <StateCell view={view} note={note} onOpen={(what) => openPanel(k.id, what)} />
          </td>
          <td className={CELL}>
            <UsedCell
              keyRow={poolKey}
              counted={SPEND_PROVIDERS.has(k.provider_slug)}
              spend={spend30d}
              provider={k.provider_slug}
              first={first}
              credits={creditsOf(k)}
              sayMissingBalance={open !== 'details' && saysBalance(k)}
              now={now}
            />
          </td>
          <td className={`${CELL} text-fg-secondary`}>
            <span className="lg:hidden">Last used: </span>
            {used ? used.replace(/^./, (c) => c.toUpperCase()) : 'Not yet'}
            {used && usedHere(k.provider_slug) === false ? <span className="block text-2xs text-fg-faint max-lg:inline"> by another app</span> : null}
          </td>
          <td className={`${CELL} max-lg:ml-auto`}>
            <div className="flex items-center justify-end gap-1">
              {rowButton(k, view)}
              <span className="max-lg:absolute max-lg:top-2 max-lg:right-3">{rowMenu(k)}</span>
            </div>
          </td>
        </tr>
        {open || result ? underRow(`${k.id}:under`, <>{result}{open ? panelBody(k, open) : null}</>) : null}
      </Fragment>
    );
  }

  /** A service with no key: what it would do, and the button that adds one. */
  function emptyRow(provider: string) {
    const meta = PROVIDER_META[provider]!;
    const isOpen = addProvider === provider && addAt === 'row';
    return (
      <tr className={ROW} data-testid="byok-empty-row">
        <th scope="row" className={`${CELL} text-left font-medium text-fg max-lg:basis-full`}>
          <ServiceCell provider={provider}>
            <span className="flex items-center gap-1">
              {providerShortName(provider)}
              <InfoHint content={`${providerPurpose(provider, aiProvider) ?? meta.purpose} ${meta.emptyHint}`} />
            </span>
            <span className="block text-2xs font-normal text-fg-faint" data-testid={`byok-purpose-${provider}`}>
              {providerTag(provider, aiProvider)}
            </span>
          </ServiceCell>
        </th>
        <td className={CELL}>
          {noKeys ? (
            <span className="text-2xs text-fg-faint">{meta.emptyNote ?? '—'}</span>
          ) : (
            <StateCell view={{ state: 'not_connected', detail: meta.emptyHint, action: null }} note={meta.emptyNote ? { text: meta.emptyNote, tone: 'muted' } : null} />
          )}
        </td>
        <td className={CELL}>
          <UsedCell keyRow={null} counted={SPEND_PROVIDERS.has(provider)} spend={spend30d} provider={provider} first sayMissingBalance={false} now={now} />
        </td>
        <td className={`${CELL} text-fg-faint max-lg:hidden`}>—</td>
        <td className={`${CELL} max-lg:ml-auto`}>
          <div className="flex justify-end">
            {mayEdit ? (
              <Btn kind={isOpen ? 'quiet' : 'save'} glyph={isOpen ? undefined : 'key'}
                size="sm"
                variant="ghost"
                type="button"
                aria-expanded={isOpen}
                aria-label={isOpen ? `Cancel adding a key for ${meta.name}` : `Add key for ${meta.name}`}
                onClick={() => openAddForm(provider)}
              >
                <span className="whitespace-nowrap">{isOpen ? 'Cancel' : 'Add key'}</span>
              </Btn>
            ) : null}
          </div>
        </td>
      </tr>
    );
  }

  /** Paste, name, expiry, where it is used, Save & validate: the same form under a row and at the top. */
  function addForm(provider: string, pickService: boolean): ReactNode {
    const meta = PROVIDER_META[provider];
    if (!meta) return null;
    // Live check of the draft key, with the server's own wording.
    const draft = prepareByokSecret(provider, newKeyVal, { baseUrl: hasBaseUrl(provider) ? newBaseUrl : null });
    const liveKeyError = keyTouched && newKeyVal.trim() && !draft.ok ? draft.message : null;
    const visibleKeyError = keyError ?? liveKeyError ?? undefined;
    const removedParts = draft.ok ? draft.removed : [];
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void addKey(provider);
        }}
        className="space-y-3"
        aria-label={`Add a key for ${meta.name}`}
        data-testid="byok-add-form"
      >
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          {pickService ? (
            <SelectField
              label="Service"
              value={provider}
              onChange={(e) => {
                resetAddForm();
                setAddProvider(e.target.value);
              }}
            >
              {DISPLAY_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_META[p]!.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <a
            href={meta.consoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex min-h-8 items-center text-sm ${LINK_ACCENT} max-sm:min-h-10`}
          >
            Get a key from {providerShortName(provider)} ↗
          </a>
        </div>
        {meta.guidance && <div className="max-w-md text-xs text-fg-faint">{meta.guidance}</div>}
        {provider === 'supabase' && (
          <SupabaseTokenReuse
            onSaved={(message) => {
              setNotice({ scope: 'provider:supabase', ok: true, message });
              setAddProvider(null);
              reload();
            }}
          />
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <SecretInput
              label="Key"
              value={newKeyVal}
              onChange={(e) => {
                setNewKeyVal(e.target.value);
                setKeyError(null);
              }}
              onPaste={() => setKeyTouched(true)}
              onBlur={() => {
                if (newKeyVal.trim()) setKeyTouched(true);
              }}
              placeholder={meta.placeholder}
              error={visibleKeyError}
              autoFocus
            />
            {!visibleKeyError && removedParts.length > 0 && <RemovedHint removed={removedParts} />}
          </div>
          <Input
            label="Name (optional)"
            type="text"
            value={newKeyLabel}
            onChange={(e) => setNewKeyLabel(e.target.value)}
            placeholder="e.g. personal, team, backup"
          />
          <Input
            label="Expires on (optional)"
            type="date"
            value={newExpiry}
            onChange={(e) => setNewExpiry(e.target.value)}
            tooltip="If the provider gave the key an expiry date, enter it and Mushi Mushi warns you a week before."
          />
          {provider === 'openai' && (
            <div className="space-y-1">
              <Input
                label="Base URL (optional)"
                type="url"
                value={newBaseUrl}
                onChange={(e) => {
                  setNewBaseUrl(e.target.value);
                  setBaseUrlError(null);
                }}
                placeholder="e.g. https://your-host.example.com/v1"
                autoComplete="url"
                error={baseUrlError ?? undefined}
                tooltip="For other OpenAI-compatible services, such as Azure or Together. Known hosted providers are allowed."
              />
              <p className="text-xs text-fg-faint">https only. For Azure, Together and the like.</p>
            </div>
          )}
          {provider === 'firecrawl' && (
            <div className="space-y-1">
              <Input
                label="Firecrawl server address (optional)"
                type="url"
                value={newBaseUrl}
                onChange={(e) => {
                  setNewBaseUrl(e.target.value);
                  setBaseUrlError(null);
                }}
                placeholder="e.g. https://firecrawl.your-domain.com"
                autoComplete="url"
                error={baseUrlError ?? undefined}
              />
              <p className="text-xs text-fg-faint">{FIRECRAWL_SERVER_HELP}</p>
            </div>
          )}
        </div>
        {provider !== 'supabase' && scopeOptions(sharing, universal).length > 1 && (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <SegmentedControl
                label="Use this key for"
                ariaLabel="Use this key for"
                wrap
                className="inline-flex"
                value={formScope(provider)}
                options={scopeOptions(sharing, universal)}
                onChange={setNewScope}
              />
              <ConfigHelp helpId="byok.key_scope" ariaLabel="Help: where a key is used" />
            </div>
            <div className="max-w-md text-xs text-fg-faint">
              {scopeReach(formScope(provider), sharing, universal)} {RESOLUTION_ORDER_HINT}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="save" type="submit" size="sm" loading={adding}>
            Save &amp; validate
          </Btn>
          <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={() => setAddProvider(null)}>
            Cancel
          </Btn>
          {formError && <ResultChip tone="error">{formError}</ResultChip>}
        </div>
        <div className="max-w-md text-xs text-fg-faint">
          Mushi Mushi checks the key with {meta.name} before using it.
          {keysOf(provider).length > 0 && ' A new key is tried after your existing ones.'}
        </div>
      </form>
    );
  }

  const topForm = addProvider !== null && addAt === 'top';
  const addButton = (
    <Btn kind="save" glyph="key"
      size="sm"
      variant="primary"
      type="button"
      onClick={() => openAddForm(aiProvider === 'openai' ? 'openai' : 'anthropic', 'top')}
      data-testid="byok-add-key"
    >
      Add a key
    </Btn>
  );

  return (
    <>
      {alert && (
        <div role="status" data-testid="byok-alert">
          <StatusBannerShell
            tone={alert.tone}
            title={alert.title}
            subtitle={alert.body}
            action={
              !mayEdit ? null : alert.action !== 'test' ? (
                <Btn kind="save" glyph="key" size="sm" variant="ghost" type="button" onClick={() => showAddForm(alert.provider)}>
                  {alert.action === 'replace' ? 'Replace key' : 'Add a backup key'}
                </Btn>
              ) : alertKey && !readOnlyKey(alertKey) ? (
                <Btn kind="run" size="sm" variant="ghost" type="button" loading={testPending === alert.keyId} onClick={() => void testKey(alertKey)}>
                  Test it again
                </Btn>
              ) : (
                <span className="text-xs text-fg-secondary">An owner or admin can test it</span>
              )
            }
          />
        </div>
      )}

      <Card className="scroll-mt-6" id="ai-keys" data-testid="byok-keys">
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="flex items-center gap-2 section-title">{panelIcon('Keys')}Keys</h2>
          {/* One line; the rest behind the (i). It ran to six lines at 390 px (round-2 review 2026-11-18). */}
          <span className="inline-flex items-center gap-1 text-2xs text-fg-faint">
            Encrypted, billed to you
            <InfoHint
              content={`Add more than one key for a service and Mushi Mushi switches to the next when one runs out.${
                universal?.canAdd
                  ? ' A key for "All my apps" is added once and used by every app you own.'
                  : sharing
                    ? ` A key marked "All apps" is shared by every app in ${sharing.organizationName}, so you add it once.`
                    : ''
              }`}
            />
          </span>
          {/* The open form has its own Cancel. */}
          {noKeys || topForm || !mayEdit ? null : <div className="ml-auto">{addButton}</div>}
        </div>
        {noKeys && !topForm && mayEdit ? (
          // A new app: one clear next step over the list of services, never an empty table.
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-rule-subtle py-3 phone:-mx-4 phone:px-4" data-testid="byok-first-key">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium text-fg">Add your first key</p>
              <div className="max-w-md text-xs text-fg-faint">One Claude or OpenAI key is enough. Until then Mushi Mushi uses its shared key.</div>
            </div>
            {addButton}
          </div>
        ) : null}
        {topForm && addProvider ? <div className="border-t border-rule-subtle py-3 phone:-mx-4 phone:px-4">{addForm(addProvider, true)}</div> : null}
        <div className="phone:-mx-4 phone:-mb-3">
          <ResponsiveTable ariaLabel="Saved keys">
          <table className="w-full text-left text-sm max-lg:block lg:table-fixed">
            <caption className="sr-only">Saved keys and the services you can connect</caption>
            <thead className="border-t border-rule-subtle max-lg:sr-only">
              <tr>
                <th scope="col" className={`${HEAD} w-1/4`}>Key</th>
                <th scope="col" className={`${HEAD} w-1/5`}>{noKeys ? 'Until you add one' : 'State'}</th>
                <th scope="col" className={`${HEAD} w-1/4`}>
                  <span className="inline-flex items-center gap-1">
                    Used, 30 days
                    <InfoHint content="What this app spent through the service, on any key. A Cursor key shows how much of its account's plan is used; the tick is where new fixes stop using it." />
                  </span>
                </th>
                <th scope="col" className={`${HEAD} w-2/15`}>Last used</th>
                <th scope="col" className={HEAD}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {providers.map((provider) => {
              const own = keysOf(provider);
              const isOpen = addProvider === provider && addAt === 'row';
              const result = noticeHere(`provider:${provider}`);
              return (
                // One body per service: its keys stay together, and links to #key-<service> land on it.
                <tbody key={provider} id={`key-${provider}`} className="scroll-mt-20 max-lg:block">
                  {own.length > 0 ? own.map((k, i) => keyRow(k, i === 0)) : emptyRow(provider)}
                  {isOpen || result ? underRow(`${provider}:under`, <>{result}{isOpen ? addForm(provider, false) : null}</>) : null}
                </tbody>
              );
            })}
          </table>
          </ResponsiveTable>
          {mayEdit && rows.some((r) => readOnlyKey(r.key)) ? (
            <div className="border-t border-rule-subtle py-2 text-sm text-fg-secondary phone:px-4" data-testid="byok-who-can">
              An owner or admin can change or remove shared keys.
            </div>
          ) : null}
        </div>
      </Card>

      <SettingsList
        title="How AI runs"
        // Said once for the panel: the same sentence stood under three rows.
        description={sharing && !sharing.canManage ? <span className="text-sm">An owner or admin can change what is shared</span> : undefined}
      >
        <AiProviderSection
          keysToken={allKeys.filter((k) => k.provider_slug === 'openai').map((k) => k.id).join(',')}
          onProvider={setAiProvider}
          onNeedOpenAiKey={() => showAddForm('openai')}
          sayWho={!sharing || sharing.canManage}
        />
        {cursorKeys.length > 0 ? (
          <CursorCapsRow
            keys={cursorKeys}
            nameOf={(k) => k.label ?? k.key_hint ?? 'this key'}
            canEdit={(k) => !readOnlyKey(k)}
            sayWho={!sharing || sharing.canManage}
            savingId={meterSaving}
            onSave={(k, patch) => void saveUsage(k, patch)}
          />
        ) : null}
        {cursorToken ? <ReviewFollowupsSection keysToken={cursorToken} sayWho={!sharing || sharing.canManage} /> : null}
        <AiPrivacySection />
      </SettingsList>

      {moveTarget && (
        <ConfirmDialog confirmKind="save"
          title={
            moveTarget.scope === 'universal'
              ? 'Use this key in all your apps?'
              : moveTarget.scope === 'organization'
                ? `Use this key in ${sharing ? appsPhrase(sharing) : 'every app in this organization'}?`
                : 'Use this key in this app only?'
          }
          body={
            moveTarget.scope === 'universal'
              ? `${myAppsPhrase(universal).replace(/^./, (c) => c.toUpperCase())} can use the key ending in ${moveTarget.key.key_hint ?? '****'}. An app's own key and its organization's key are still tried first. Only you can change or remove it.`
              : moveTarget.scope === 'organization'
                ? `Every app in ${sharing?.organizationName ?? 'this organization'} can use the key ending in ${moveTarget.key.key_hint ?? '****'}. Apps with no key of their own for this service start billing to it; an app's own key is still tried first.${isUniversalKey(moveTarget.key) ? ' Your apps in other organizations stop using it.' : ''}`
                : `Only this app keeps the key ending in ${moveTarget.key.key_hint ?? '****'}. ${isUniversalKey(moveTarget.key) ? 'Your other apps stop using it' : `The other apps in ${sharing?.organizationName ?? 'the organization'} stop using it`} and fall back to their own keys, or Mushi Mushi's own key where there is one.`
          }
          confirmLabel={
            moveTarget.scope === 'universal'
              ? 'Use in all my apps'
              : moveTarget.scope === 'organization'
                ? 'Use in this organization'
                : 'Use in this app only'
          }
          cancelLabel="Cancel"
          loading={scopePending === moveTarget.key.id}
          onConfirm={async () => {
            await moveKey(moveTarget.key, moveTarget.scope)
            setMoveTarget(null)
            setPanel(null)
          }}
          onCancel={() => {
            if (scopePending !== moveTarget.key.id) setMoveTarget(null)
          }}
        />
      )}

      {disableTarget && (
        <ConfirmDialog confirmKind="destructive"
          title={`Turn off this ${PROVIDER_META[disableTarget.provider_slug]?.name ?? disableTarget.provider_slug} key?`}
          body={`${isUniversalKey(disableTarget) ? 'This key is used by all your apps: every one stops using it. ' : isSharedKey(disableTarget) ? 'This key is shared: every app in your organization stops using it. ' : ''}Mushi Mushi stops using the key ending in ${disableTarget.key_hint ?? '****'} and switches to your next key for this service, or Mushi Mushi's own key where there is one. To turn it back on later, press Test and then Turn on.`}
          confirmLabel="Turn off key"
          cancelLabel="Keep it on"
          tone="danger"
          loading={togglePending === disableTarget.id}
          onConfirm={async () => {
            await toggleKey(disableTarget)
            setDisableTarget(null)
          }}
          onCancel={() => {
            if (togglePending !== disableTarget.id) setDisableTarget(null)
          }}
        />
      )}

      {removeTarget && (
        <ConfirmDialog confirmKind="destructive"
          title={`Remove this ${PROVIDER_META[removeTarget.provider_slug]?.name ?? removeTarget.provider_slug} key?`}
          body={`${!isLegacyKey(removeTarget) && isUniversalKey(removeTarget as PoolKey) ? 'This key is used by all your apps: every one loses it. ' : !isLegacyKey(removeTarget) && isSharedKey(removeTarget as PoolKey) ? 'This key is shared: every app in your organization loses it. ' : ''}The ${isLegacyKey(removeTarget) ? 'old key' : 'key'} ending in ${removeTarget.key_hint ?? '****'} is deleted for good. Mushi Mushi then uses your other keys for this service, or Mushi Mushi's own key where there is one.`}
          confirmLabel="Remove key"
          cancelLabel="Keep key"
          tone="danger"
          loading={removing}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            if (!removing) setRemoveTarget(null);
          }}
        />
      )}
    </>
  );
}
