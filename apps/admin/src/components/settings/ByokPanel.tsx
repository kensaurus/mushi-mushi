/**
 * FILE: apps/admin/src/components/settings/ByokPanel.tsx
 * PURPOSE: Settings → AI keys. One row per provider (logo, what it does,
 *          whether it works, the one thing to do), and under it each saved
 *          key with its own plain-English status and buttons. Several keys
 *          per provider form a pool: when one runs out, the next is tried.
 *
 *          Every status comes from keyStatus.ts, the same rules the page
 *          banner and the tab badge use.
 */

import { useState } from 'react';
import { apiFetch } from '../../lib/supabase';
import { Input, SecretInput, Btn, ErrorAlert, ResultChip, SegmentedControl, Tooltip, InfoHint } from '../ui';
import { ConfigHelp } from '../ConfigHelp';
import { BrandIcon } from '../ui/BrandIcon';
import { IconTrash } from '../icons';
import { PanelSkeleton } from '../skeletons/PanelSkeleton';
import { ConfirmDialog } from '../ConfirmDialog';
import { isByokLocked, useEntitlements } from '../../lib/useEntitlements';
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
import { creditsLine, spendLine, type ByokCreditsResponse, type ProviderSpend } from './byokCredits';
import { ChipLine } from './ChipLine';
import {
  isLegacyKey,
  keyStatusView,
  isReplacedKeyView,
  duplicateKeyCopies,
  providerStatusView,
  type KeyStatusView,
  type LegacyKey,
  type ManagedKey,
} from './keyStatus';
import { RowStatus, SettingsList, SettingsRow } from './SettingsRow';
import { SpendDownSection } from './SpendDownSection';
import { ReviewFollowupsSection } from './ReviewFollowupsSection';
import { AiProviderSection, type AiProvider } from './AiProviderSection';
import { AiPrivacySection } from './AiPrivacySection';
import { SupabaseTokenReuse } from './SupabaseTokenReuse';
import { StatusPill } from '../signal/StatusMark';
import { CursorReachLine } from './CursorReachLine';
import { CursorUsageLine, type UsagePatch } from './CursorUsageLine';
import { consoleDate } from '../../lib/format';
import { keyCopiesSentence, orgAiKeysPath, type KeyCopies } from '../../lib/orgAiKeys';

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
  /** Shown when the provider has no key. */
  emptyDetail: string;
  /** Extra setup steps shown in the add form. */
  guidance?: string;
}

/**
 * A key card's one line under the "Run AI on" choice. With OpenAI chosen the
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
    emptyDetail: "Using Mushi Mushi's shared key.",
  },
  openai: {
    name: 'OpenAI',
    purpose: 'Backup when Anthropic is unavailable, search embeddings, and speech-to-text for voice reports.',
    placeholder: 'sk-proj-…',
    consoleUrl: 'https://platform.openai.com/api-keys',
    emptyDetail: "No backup key: the server's shared one, if any.",
  },
  openrouter: {
    name: 'OpenRouter',
    purpose: 'One key for many models. Used as a backup after your OpenAI keys (not for speech-to-text or fine-tuning).',
    placeholder: 'sk-or-v1-…',
    consoleUrl: 'https://openrouter.ai/settings/keys',
    emptyDetail: 'Optional backup.',
  },
  cursor: {
    name: 'Cursor cloud agent',
    purpose: 'Lets Mushi Mushi hand a fix to a Cursor cloud agent, which opens a pull request.',
    placeholder: 'crsr_…',
    consoleUrl: 'https://cursor.com/dashboard/integrations',
    emptyDetail: 'Add a key to send fixes to Cursor.',
  },
  firecrawl: {
    name: 'Firecrawl',
    purpose: 'Reads public web pages, such as library docs, while diagnosing and mapping your app.',
    placeholder: 'fc-…',
    consoleUrl: 'https://www.firecrawl.dev/app/api-keys',
    emptyDetail: "No key: the server's shared one, if any.",
  },
  browserbase: {
    name: 'Browserbase',
    purpose: 'Runs your scheduled browser tests in a cloud browser on your own account.',
    placeholder: 'bb-…',
    consoleUrl: 'https://www.browserbase.com/settings',
    emptyDetail: "No key: the server's shared account, if any.",
  },
  supabase: {
    name: 'Supabase (read-only)',
    purpose: "Lets diagnoses read your app's database structure, advisors, functions and logs. Mushi Mushi never writes to it.",
    placeholder: 'sbp_…',
    consoleUrl: 'https://supabase.com/dashboard/account/tokens',
    emptyDetail: 'Not linked: diagnoses miss your database.',
    guidance:
      'Create a scoped token: this one project only; Database, Edge Functions, Advisors and Logs set to Read and nothing else; with an expiry date (copy that date into "Expires on" below). Save the project ref under General first, because the token is checked against it.',
  },
};

/**
 * Two to four words per provider shown under its name; the full purpose sits in the (i) beside
 * them. Seven one-line purposes made this tab a wall (text walls round 3, owner 2026-12-15).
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

/** "$2.47 · 619 calls · 5,411,238 tokens · 619 on your keys": spendLine's facts as chips. */
function spendChips(s: ProviderSpend | undefined): string[] {
  if (!s || s.calls === 0) return ['No calls from this app · 30 d'];
  const n = new Intl.NumberFormat('en-US');
  return [
    `$${s.costUsd.toFixed(2)} · 30 d`,
    `${n.format(s.calls)} ${s.calls === 1 ? 'call' : 'calls'}`,
    `${n.format(s.inputTokens + s.outputTokens)} tokens`,
    `${n.format(s.byokCalls)} on your keys`,
    ...(s.unpricedCalls ? [`${n.format(s.unpricedCalls)} not priced yet`] : []),
  ];
}

// Kept on one line: byok-lifecycle-contract.test.ts asserts the provider order.
// prettier-ignore
const DISPLAY_PROVIDERS = ['anthropic', 'openai', 'openrouter', 'cursor', 'firecrawl', 'browserbase', 'supabase'] as const;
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
    <p className="text-xs text-fg-muted">
      We removed{' '}
      {removed.map((part, i) => (
        <span key={part}>
          {i > 0 && ' and '}
          {part.endsWith('=') ? <code className="font-mono text-fg-secondary">{part}</code> : part}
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

/** The provider row's main button, from what its status asks for. */
/** True when a key row already shows exactly this provider status (same state, label and reason). */
function sameAsAKey(
  view: KeyStatusView,
  keys: readonly ManagedKey[],
  keyView: (k: ManagedKey) => KeyStatusView,
): boolean {
  return keys.some((k) => {
    const v = keyView(k);
    return v.state === view.state && v.label === view.label && v.detail === view.detail;
  });
}

function providerActionLabel(view: KeyStatusView, keyCount: number): string {
  if (keyCount === 0) return 'Add key';
  if (view.action === 'replace') return 'Replace key';
  if (view.action === 'add_backup') return 'Add backup key';
  return 'Add another key';
}

export function ByokPanel() {
  const entitlements = useEntitlements();
  const byokLocked = isByokLocked(entitlements);
  // The saved "Run AI on" choice, so each key card says what it does under it.
  const [aiProvider, setAiProvider] = useState<AiProvider | null>(null);
  const pool = useByokPool(!byokLocked);
  // Free reads: the provider's own balance where it publishes one, and what
  // Mushi recorded spending through each provider in the last 30 days.
  const credits = usePageData<ByokCreditsResponse>(byokLocked ? null : '/v1/admin/byok/credits');

  const [addProvider, setAddProvider] = useState<string | null>(null);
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
  const [expiryEdit, setExpiryEdit] = useState<{ id: string; value: string } | null>(null);
  const [expirySaving, setExpirySaving] = useState(false);
  const [meterSaving, setMeterSaving] = useState<string | null>(null);
  // Null = the default for the provider: "All my apps" where the user may
  // add one (ADR 0031), else "This organization", else this app.
  const [newScope, setNewScope] = useState<KeyScope | null>(null);
  const [scopePending, setScopePending] = useState<string | null>(null);
  // The key whose "where is it used" picker is open. Nine keys each carried
  // the same three-option control (round-3 review 2026-11-19); the scope chip
  // now opens it for one key at a time.
  const [scopeOpen, setScopeOpen] = useState<string | null>(null);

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

  function openAddForm(provider: string) {
    resetAddForm();
    setAddProvider(addProvider === provider ? null : provider);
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
      setExpiryEdit(null);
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

  if (entitlements.loading || pool.loading)
    return <PanelSkeleton rows={4} label="Loading your keys" inCard={false} />;
  if (pool.error)
    return <ErrorAlert message={`Couldn't load your keys: ${pool.error}`} onRetry={reload} />;

  const allKeys = pool.data?.keys ?? [];
  const legacyKeys = pool.data?.legacyKeys ?? [];
  const duplicates = duplicateKeyCopies([...allKeys, ...legacyKeys]);
  // Whether this app ran a call on its own keys for the provider in the last
  // 30 days (the same numbers as the usage line). A shared key's "last used"
  // is any app's, so without this the row said "last used 12h ago" beside
  // "No AI calls from this app" (round-3 review 2026-11-19).
  const usedHere = (provider: string): boolean | undefined => {
    const spend = credits.data?.spend30d;
    if (!Array.isArray(spend) || !SPEND_PROVIDERS.has(provider)) return undefined;
    return (spend.find((s) => s.provider === provider)?.byokCalls ?? 0) > 0;
  };

  const noticeHere = (scope: string) =>
    notice?.scope === scope ? (
      <ResultChip tone={notice.ok ? 'success' : 'error'}>{notice.message}</ResultChip>
    ) : null;

  // A plain function, not a component: a component defined in render would
  // remount on every keystroke and drop focus from the expiry field.
  /** The credits lines of this provider's keys listed above `k` (the card's own order). */
  function earlierCreditsTexts(k: ManagedKey): string[] {
    const above = allKeys
      .filter((x) => x.provider_slug === k.provider_slug)
      .sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));
    const at = above.findIndex((x) => x.id === k.id);
    return (at < 0 ? [] : above.slice(0, at))
      .map((x) => credits.data?.keys?.find((c) => c.id === x.id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .map((c) => creditsLine(c.credits).text);
  }

  function keyLine(k: ManagedKey) {
    const meta = PROVIDER_META[k.provider_slug];
    const view = keyStatusView(k, { pool: allKeys, providerName: meta?.name, usedHere: usedHere(k.provider_slug) });
    const legacy = isLegacyKey(k);
    const poolKey = legacy ? null : (k as PoolKey);
    const canEnable = poolKey?.status === 'disabled' && k.test_status === 'ok';
    const editingExpiry = poolKey && expiryEdit?.id === poolKey.id;
    const expires = poolKey ? formatDay(poolKey.expires_at) : null;
    const hint = k.key_hint ?? '…****';
    const name = `${legacy ? 'old ' : ''}key ${hint}`;
    const keyScope: KeyScope = poolKey?.scope ?? 'project';
    // An organization key changes every app in it: owners and admins manage
    // it. A universal key changes every app of its owner: only they do.
    const readOnly =
      (keyScope === 'organization' && !sharing?.canManage) || (keyScope === 'universal' && !poolKey?.ownedByMe);
    const rowScopes =
      poolKey && !readOnly && sharing?.canManage && poolKey.provider_slug !== 'supabase'
        ? scopeOptions(sharing, universal, keyScope, poolKey.addedByMe === true)
        : [];
    return (
      <li
        key={k.id}
        className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-mono text-fg-secondary">{hint}</span>
            {poolKey && (() => {
              // Where a key is used is a fact, not a state: one outlined tag for every scope (ADR 0077).
              const chipClass = 'rounded-full border border-edge-subtle bg-surface-raised px-2 py-0.5 text-2xs font-medium text-fg-secondary';
              if (rowScopes.length <= 1) return <span className={chipClass}>{scopeChipLabel(poolKey, sharing)}</span>;
              const open = scopeOpen === poolKey.id;
              return (
                <button
                  type="button"
                  className={`${chipClass} inline-flex items-center gap-0.5 hover:bg-surface-overlay hover:text-fg max-sm:min-h-10 max-sm:px-3`}
                  aria-expanded={open}
                  aria-label={`${scopeChipLabel(poolKey, sharing)}: change where ${name} is used`}
                  data-testid="byok-scope-chip"
                  onClick={() => setScopeOpen(open ? null : poolKey.id)}
                >
                  {scopeChipLabel(poolKey, sharing)}
                  <span aria-hidden="true">{open ? '▴' : '▾'}</span>
                </button>
              );
            })()}
            {legacy ? (
              <span className="text-fg-muted">legacy credential (saved before key pools)</span>
            ) : k.label ? (
              <span className="text-fg-muted">{k.label}</span>
            ) : null}
          </p>
          <RowStatus status={isReplacedKeyView(view) ? { ...view, label: view.label ?? 'Replaced', mark: 'cancelled' } : view} />
          {poolKey?.provider_slug === 'cursor' && (
            <CursorReachLine reach={poolKey.repoReach} checking={testPending === poolKey.id} onCheckAgain={() => void testKey(k)} />
          )}
          {poolKey?.provider_slug === 'cursor' && (
            <CursorUsageLine keyRow={poolKey} now={Date.now()} canEdit={!readOnly} saving={meterSaving === poolKey.id} onSave={(patch) => void saveUsage(poolKey, patch)} />
          )}
          {(() => {
            const first = duplicates.get(k.id);
            // A copy that is turned off asks for nothing, as summarizeKeys counts it.
            if (!first || view.state === 'not_connected') return null;
            const where = isLegacyKey(first) ? 'as an old single key' : `for ${scopeChipLabel(first as PoolKey, sharing)}`;
            return (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary" data-testid="byok-duplicate-key">
                <StatusPill status="slow" label="Same key twice" />
                <span>Also saved {where} · remove one</span>
              </p>
            );
          })()}
          {(() => {
            const kc = !legacy ? credits.data?.keys?.find((c) => c.id === k.id) : undefined;
            if (!kc) return null;
            // A Cursor key's usage is the meter line above; "Cursor does not report usage" beside it contradicted it.
            if (poolKey?.provider_slug === 'cursor' && kc.credits.kind === 'unavailable') return null;
            const line = creditsLine(kc.credits);
            // Said once per provider: two copies of one key printed "OpenAI has no API for the
            // remaining balance …" twice (live walk 2026-12-05). The first key that says it keeps it.
            if (earlierCreditsTexts(k).includes(line.text)) return null;
            const toneClass =
              line.tone === 'low' ? 'text-warn' : line.tone === 'error' ? 'text-danger' : line.tone === 'ok' ? 'text-fg-secondary' : 'text-fg-muted';
            return <p className={`text-xs ${toneClass}`}>{line.text}</p>;
          })()}
          <p className="text-xs text-fg-muted">
            {k.created_at ? `Added ${formatDay(k.created_at)}` : 'Added before key history'}
            {expires ? ` · expires ${expires}` : ''}
            {k.base_url ? ` · endpoint ${k.base_url}` : ''}
          </p>
          {editingExpiry && poolKey && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveExpiry(poolKey, expiryEdit.value);
              }}
            >
              <Input
                label="Expires on"
                type="date"
                value={expiryEdit.value}
                onChange={(e) => setExpiryEdit({ id: poolKey.id, value: e.target.value })}
              />
              <Btn kind="save" type="submit" size="sm" loading={expirySaving}>
                Save date
              </Btn>
              <Btn kind="quiet" type="button" size="sm" variant="ghost" onClick={() => setExpiryEdit(null)}>
                Cancel
              </Btn>
            </form>
          )}
          {readOnly && (
            <p className="text-xs text-fg-muted">
              {keyScope === 'universal'
                ? poolKey?.movableByMe
                  ? 'You added this key on a test account. Move it to this workspace to manage it here.'
                  : "Another owner's key for all of their apps. Only they can change or remove it."
                : 'Shared by your organization. An owner or admin can change or remove it.'}
            </p>
          )}
          {/* Lead 2026-12-05: an owner or admin removes another owner's key once it stops working,
              on the organization's AI keys page (Mushi tests it there first). */}
          {readOnly && keyScope === 'universal' && !poolKey?.movableByMe && sharing?.canManage && sharing.organizationId && (
            <Btn kind="open" size="sm" variant="link" to={orgAiKeysPath(sharing.organizationId)} data-testid="byok-org-keys-link">
              It no longer works? Remove it in {sharing.organizationName}&apos;s AI keys
            </Btn>
          )}
          {/* "Move to this workspace" (owner, 2026-12-01): a user-level key becomes this organization's. */}
          {poolKey && keyScope === 'universal' && poolKey.movableByMe && sharing?.canManage && (
            <div>
              <Btn kind="save"
                size="sm"
                variant={readOnly ? 'primary' : 'ghost'}
                type="button"
                data-testid="byok-move-to-workspace"
                loading={scopePending === poolKey.id}
                onClick={() => setMoveTarget({ key: poolKey, scope: 'organization' })}
              >
                Move to this workspace
              </Btn>
            </div>
          )}
          {poolKey?.scope === 'universal' && poolKey.ownedByMe && poolKey.servesThisApp === false && (
            <p className="text-xs text-fg-muted">
              Not used in this app: your all-apps keys serve the organizations you own.
            </p>
          )}
          {poolKey && rowScopes.length > 1 && scopeOpen === poolKey.id && (
            // No visible "Used by" on every row (it repeated nine times, round-2
            // review 2026-11-18): the options say where the key is used.
            <SegmentedControl
              size="sm"
              wrap
              ariaLabel={`Where ${name} is used`}
              value={keyScope}
              options={rowScopes}
              onChange={(next) => {
                if (next !== keyScope && scopePending !== poolKey.id) setMoveTarget({ key: poolKey, scope: next });
              }}
            />
          )}
          {noticeHere(k.id)}
        </div>
        {!readOnly && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {view.action === 'remove' ? (
            <Btn kind="destructive" size="sm" variant="ghost" type="button" onClick={() => setRemoveTarget(k)}>
              {legacy ? 'Remove old key' : 'Remove key'}
            </Btn>
          ) : view.action === 'replace' ? (
            <Btn kind="save" glyph="key" size="sm" variant="ghost" type="button" onClick={() => openAddForm(k.provider_slug)}>
              Replace key
            </Btn>
          ) : null}
          <Tooltip content="Check this key with the provider now">
            <Btn kind="run"
              size="sm"
              variant="ghost"
              type="button"
              aria-label={`Test ${name}`}
              loading={testPending === k.id}
              onClick={() => void testKey(k)}
            >
              Test
            </Btn>
          </Tooltip>
          {/* A key that can't be turned on yet shows no disabled "Test first"
              button (a disabled button gave no reason): Test sits beside it. */}
          {poolKey && (poolKey.status === 'active' || canEnable) && (
            <Btn kind={poolKey.status === 'active' ? 'destructive' : 'save'} glyph={poolKey.status === 'active' ? 'stop' : undefined}
              size="sm"
              variant="link"
              type="button"
              loading={togglePending === poolKey.id}
              onClick={() =>
                // Turning a working key off changes which key the pipeline
                // uses, so it is confirmed; turning one on is not.
                poolKey.status === 'active' ? setDisableTarget(poolKey) : void toggleKey(poolKey)
              }
            >
              {poolKey.status === 'active' ? 'Turn off' : 'Turn on'}
            </Btn>
          )}
          {poolKey && !editingExpiry && (
            <Btn kind="save" glyph="edit"
              size="sm"
              variant="link"
              type="button"
              onClick={() =>
                setExpiryEdit({ id: poolKey.id, value: poolKey.expires_at?.slice(0, 10) ?? '' })
              }
            >
              {expires ? 'Change expiry' : 'Add expiry date'}
            </Btn>
          )}
          {view.action !== 'remove' && (
            <Tooltip content="Remove this key">
              <Btn kind="destructive" glyph="none"
                size="sm"
                variant="ghost"
                type="button"
                aria-label={`Remove ${name}`}
                onClick={() => setRemoveTarget(k)}
              >
                <IconTrash />
              </Btn>
            </Tooltip>
          )}
        </div>
        )}
      </li>
    );
  }

  return (
    <>
      <SettingsList
        title="AI keys"
        // One line; the rest behind the (i). It ran to six lines at 390 px (round-2 review 2026-11-18).
        description={
          <span className="inline-flex items-center gap-1.5">
            <span>Stored encrypted, billed to your own accounts.</span>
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
        }
      >
        <AiProviderSection
          keysToken={allKeys.filter((k) => k.provider_slug === 'openai').map((k) => k.id).join(',')}
          onProvider={setAiProvider}
          onNeedOpenAiKey={() => {
            if (addProvider !== 'openai') openAddForm('openai');
            document.getElementById('key-openai')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }}
        />
        {DISPLAY_PROVIDERS.map((provider) => {
          const meta = PROVIDER_META[provider];
          if (!meta) return null;
          const providerKeys = allKeys
            .filter((k) => k.provider_slug === provider)
            .sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));
          const providerLegacyKeys = legacyKeys.filter((k: LegacyKey) => k.provider_slug === provider);
          const keyCount = providerKeys.length + providerLegacyKeys.length;
          const view = providerStatusView(provider, allKeys, legacyKeys, {
            providerName: meta.name,
            emptyDetail: meta.emptyDetail,
            usedHere: usedHere(provider),
          });
          // A provider status identical to one of its key rows says the same
          // thing twice ("Working · Verified 7h ago" on both); show it only
          // when it adds something (round-3 review 2026-11-19).
          const providerStatus = sameAsAKey(view, [...providerKeys, ...providerLegacyKeys], (k) =>
            keyStatusView(k, { pool: allKeys, providerName: meta.name, usedHere: usedHere(provider) }),
          )
            ? undefined
            : view;
          const isOpen = addProvider === provider;
          // Live check of the draft key, with the server's own wording.
          const draft = isOpen
            ? prepareByokSecret(provider, newKeyVal, {
                baseUrl: hasBaseUrl(provider) ? newBaseUrl : null,
              })
            : null;
          const liveKeyError =
            keyTouched && newKeyVal.trim() && draft && !draft.ok ? draft.message : null;
          const visibleKeyError = keyError ?? liveKeyError ?? undefined;
          const removedParts = draft?.ok ? draft.removed : [];

          return (
            <SettingsRow
              key={provider}
              id={`key-${provider}`}
              icon={<BrandIcon brand={provider} size={18} decorative />}
              title={meta.name}
              purpose={(() => {
                const full = providerPurpose(provider, aiProvider) ?? meta.purpose;
                const tag = providerTag(provider, aiProvider);
                return tag ? (
                  <span className="inline-flex items-center gap-1" data-testid={`byok-purpose-${provider}`}>
                    <span title={full}>{tag}</span>
                    <InfoHint content={full} />
                  </span>
                ) : full;
              })()}
              status={providerStatus}
              action={
                <>
                  <a
                    href={meta.consoleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`text-sm ${LINK_ACCENT} max-sm:inline-flex max-sm:min-h-10 max-sm:items-center`}
                  >
                    Get a key ↗
                  </a>
                  <Btn kind={isOpen ? 'quiet' : 'save'} glyph={isOpen ? undefined : 'key'}
                    size="sm"
                    // A list is one area (ADR 0130): its rows are tinted, never filled.
                    variant="ghost"
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => openAddForm(provider)}
                  >
                    {isOpen ? 'Cancel' : providerActionLabel(view, keyCount)}
                  </Btn>
                </>
              }
            >
              {noticeHere(`provider:${provider}`)}
              {provider === 'supabase' && (
                <SupabaseTokenReuse
                  onSaved={(message) => {
                    setNotice({ scope: 'provider:supabase', ok: true, message });
                    reload();
                  }}
                />
              )}
              {Array.isArray(credits.data?.spend30d) && SPEND_PROVIDERS.has(provider) && (() => {
                // This app's 30 days as chips; the sentence is the line's title and screen-reader text.
                const s = credits.data?.spend30d?.find((x) => x.provider === provider);
                return <ChipLine text={spendLine(s)} chips={spendChips(s)} className="text-fg-muted" />;
              })()}
              {keyCount > 0 && (
                <ul className="divide-y divide-edge-subtle border-t border-edge-subtle">
                  {providerKeys.map(keyLine)}
                  {providerLegacyKeys.map(keyLine)}
                </ul>
              )}
              {provider === 'cursor' && providerKeys.length > 0 && (
                <SpendDownSection
                  canManageShared={Boolean(sharing?.canManage)}
                  keysToken={providerKeys.map((k) => k.id).join(',')}
                />
              )}
              {provider === 'cursor' && providerKeys.length > 0 && (
                <ReviewFollowupsSection keysToken={providerKeys.map((k) => k.id).join(',')} />
              )}
              {isOpen && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addKey(provider);
                  }}
                  className="space-y-3 border-t border-edge-subtle pt-3"
                >
                  {meta.guidance && <p className="text-sm text-fg-muted">{meta.guidance}</p>}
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
                      {!visibleKeyError && removedParts.length > 0 && (
                        <RemovedHint removed={removedParts} />
                      )}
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
                          label="Base URL (optional, for other OpenAI-compatible services such as Azure or Together)"
                          type="url"
                          value={newBaseUrl}
                          onChange={(e) => {
                            setNewBaseUrl(e.target.value);
                            setBaseUrlError(null);
                          }}
                          placeholder="e.g. https://your-host.example.com/v1"
                          autoComplete="url"
                          error={baseUrlError ?? undefined}
                        />
                        <p className="text-xs text-fg-muted">
                          https only. Known hosted providers are allowed.
                        </p>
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
                        <p className="text-xs text-fg-muted">{FIRECRAWL_SERVER_HELP}</p>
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
                          value={formScope(provider)}
                          options={scopeOptions(sharing, universal)}
                          onChange={setNewScope}
                        />
                        <ConfigHelp helpId="byok.key_scope" ariaLabel="Help: where a key is used" />
                      </div>
                      <p className="text-xs text-fg-muted">
                        {scopeReach(formScope(provider), sharing, universal)} {RESOLUTION_ORDER_HINT}
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Btn kind="save" type="submit" size="sm" loading={adding}>
                      Save &amp; validate
                    </Btn>
                    {formError && <ResultChip tone="error">{formError}</ResultChip>}
                  </div>
                  <p className="text-xs text-fg-muted">
                    Mushi Mushi checks the key with {meta.name} before using it.
                    {keyCount > 0 && ' A new key is tried after your existing ones.'}
                  </p>
                </form>
              )}
            </SettingsRow>
          );
        })}
      </SettingsList>

      <AiPrivacySection />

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
            setScopeOpen(null)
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
