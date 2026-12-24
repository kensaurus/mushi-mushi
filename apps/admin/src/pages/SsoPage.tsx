import { useState } from 'react';
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { apiFetch } from '../lib/supabase';
import { usePageData } from '../lib/usePageData';
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers';
import {
  Card,
  Badge,
  Btn,
  Input,
  SelectField,
  EmptyState,
  CodeValue,
} from '../components/ui';
import { TableSkeleton } from '../components/skeletons/TableSkeleton';
import { useToast } from '../lib/toast';
import { useEntitlements } from '../lib/useEntitlements';
import { UpgradePrompt } from '../components/billing/UpgradePrompt';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SsoProtocolGuide } from '../components/sso/SsoProtocolGuide';
import { SsoStatusBanner } from '../components/sso/SsoStatusBanner';
import { SsoSnapshotStrip } from '../components/sso/SsoSnapshotStrip';
import { SsoReadout } from '../components/sso/SsoReadout';
import { SsoDomainsCard } from '../components/sso/SsoDomainsCard';
import { EMPTY_SSO_STATS, type SsoStats } from '../components/sso/types';
import { CHIP_TONE } from '../lib/chipTone'
import { HelpNote } from '../components/ui/HelpNote'
import { ListRow, ListRows, PanelGroup } from '../components/ui/page-layout'
import { PageLoadError } from '../components/PageLoadError'

interface SsoConfig {
  id: string;
  provider_type: string;
  provider_name: string;
  metadata_url: string | null;
  entity_id: string | null;
  acs_url: string | null;
  is_active: boolean;
  sso_provider_id: string | null;
  registration_status: 'pending' | 'registered' | 'failed' | 'disabled' | 'manual_required';
  registration_error: string | null;
  registered_at: string | null;
  domains: string[] | null;
}

interface RegisterResult {
  id: string;
  providerId?: string;
  acsUrl?: string;
  entityId?: string;
  status: 'registered' | 'pending';
  hint?: string;
}

const REGISTRATION_TONE: Record<string, string> = {
  registered: CHIP_TONE.ok,
  pending: CHIP_TONE.warn,
  failed: CHIP_TONE.danger,
  disabled: 'bg-surface-overlay text-fg-muted',
  manual_required: CHIP_TONE.info,
};

const REGISTRATION_LABEL: Record<string, string> = {
  registered: 'Registered',
  pending: 'Pending',
  failed: 'Failed',
  disabled: 'Disconnected',
  manual_required: 'Needs Supabase support',
};

export function SsoPage() {
  const { data, loading, error, reload } = usePageData<{ configs: SsoConfig[] }>('/v1/admin/sso');
  const {
    data: statsData,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<SsoStats>('/v1/admin/sso/stats');
  const stats = statsData ?? EMPTY_SSO_STATS;
  const configs = data?.configs ?? [];
  const [form, setForm] = useState({
    providerType: 'saml',
    providerName: '',
    metadataUrl: '',
    entityId: '',
    domains: '',
    clientId: '',
    issuerUrl: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [lastRegister, setLastRegister] = useState<RegisterResult | null>(null);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [pendingDisconnect, setPendingDisconnect] = useState<SsoConfig | null>(null);
  const toast = useToast();
  const entitlements = useEntitlements();
  const ssoUnlocked = entitlements.has('sso');

  const addProvider = async () => {
    if (!form.providerName.trim()) {
      toast.error('Missing fields', 'Provider name is required.');
      return;
    }
    if (form.providerType === 'saml' && !form.metadataUrl.trim()) {
      toast.error('Missing fields', 'SAML registration requires a metadata URL.');
      return;
    }
    if (form.providerType === 'oidc' && !/^https:\/\/\S+$/i.test(form.issuerUrl.trim())) {
      toast.error('Missing fields', 'OpenID Connect needs the issuer URL, starting with https://.');
      return;
    }
    if (form.providerType === 'oidc' && !form.clientId.trim()) {
      toast.error('Missing fields', 'OIDC requires a Client ID.');
      return;
    }
    setSubmitting(true);
    const domains = form.domains
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch<RegisterResult>('/v1/admin/sso', {
      method: 'POST',
      body: JSON.stringify({
        providerType: form.providerType,
        providerName: form.providerName,
        metadataUrl: form.metadataUrl || undefined,
        entityId: form.entityId || undefined,
        domains,
        clientId: form.clientId.trim() || undefined,
        issuerUrl: form.issuerUrl.trim() || undefined,
      }),
    });
    setSubmitting(false);
    if (res.ok && res.data) {
      toast.success(
        res.data.status === 'registered'
          ? 'Identity provider registered'
          : 'Identity provider saved',
        form.providerName,
      );
      setLastRegister(res.data);
      setForm({
        providerType: 'saml',
        providerName: '',
        metadataUrl: '',
        entityId: '',
        domains: '',
        clientId: '',
        issuerUrl: '',
      });
      reload();
    } else {
      toast.error('Failed to add provider', res.error?.message);
    }
  };

  const confirmDisconnectProvider = async () => {
    if (!pendingDisconnect) return;
    const config = pendingDisconnect;
    setDisconnecting(config.id);
    const res = await apiFetch(`/v1/admin/sso/${config.id}`, { method: 'DELETE' });
    setDisconnecting(null);
    setPendingDisconnect(null);
    if (res.ok) {
      toast.success(`${config.provider_name} disconnected`);
      reload();
    } else {
      toast.error('Failed to disconnect', res.error?.message);
    }
  };

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-sso">
      <PageHeaderBar
        title="Single sign-on"
        helpTitle="About SSO"
        helpWhatIsIt="Single Sign-On lets your team log in via your corporate identity provider (Okta, Azure AD, Google Workspace, etc.) instead of email + password."
        helpUseCases={[
          'Centrally enforce MFA, password policy, and offboarding',
          'Send people with your email domain to your identity provider',
          'Pass an enterprise security review (SAML 2.0)',
        ]}
        helpHowToUse="SAML 2.0 is the supported flow today: add your IdP's metadata URL below, then paste the ACS URL and Entity ID we return into your IdP. Prove each email domain with a DNS TXT record, then test with a non-admin user from the sign-in page (Sign in with SSO). Mushi Mushi does not offer SCIM: invite people from Team, or remove them there. OIDC is recorded for audit but cannot be auto-registered — it requires Supabase enterprise tier; contact support if you need it."
      />

      <PanelGroup>
      {/* Locked plan: the upgrade panel below is the page. A status banner with its own
          "View plans" and four zero tiles ("GoTrue registration state") on top of it said
          the same thing three times (audit 2026-11-21). */}
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // The banner reads the stats: before they answer, their empty default (hasAnyProject
            // false) made it say there was no app (Screens check r8, the same rule as Spam & abuse).
            show: ssoUnlocked && statsData != null,
            children: (
              <SsoStatusBanner
                stats={stats}
                ssoUnlocked={ssoUnlocked}
                onRefresh={() => {
                  reloadStats();
                  reload();
                }}
                refreshing={statsValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: ssoUnlocked,
            children: (
              <SsoSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                hint="Registered providers, pending setup, and plan entitlement for enterprise SSO."
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show: ssoUnlocked && !shouldHideGuideWhenBannerActive(
              true,
              COMMON_HEALTHY_PRIORITIES,
              stats.topPriority,
            ),
            children: (
              <SsoProtocolGuide
                topPriority={stats.topPriority}
                flags={{
                  samlConfigured: configs.some(
                    (c) => c.provider_type === 'saml' && c.registration_status === 'registered',
                  ),
                  oidcConfigured: configs.some(
                    (c) => c.provider_type === 'oidc' && c.registration_status === 'registered',
                  ),
                }}
              />
            ),
          },
        ]}
      />

      <SsoReadout
        stats={stats}
        fetchedAt={statsFetchedAt}
        isValidating={statsValidating}
      />

      {!ssoUnlocked && !entitlements.loading && (
        <UpgradePrompt flag="sso" currentPlan={entitlements.planName} />
      )}

      {ssoUnlocked && (
        <>
          <div id="sso-providers" className="scroll-mt-16">
          {loading ? (
            <TableSkeleton rows={4} columns={4} showFilters={false} label="Loading SSO providers" />
          ) : error ? (
            <PageLoadError error={error} resource="SSO configs" onRetry={reload} />
          ) : configs.length === 0 ? (
            <EmptyState
              title="No identity providers configured"
              description="Add one below. Until one is registered, everybody signs in with email and password."
            />
          ) : (
            <Card>
              <h3 className="text-xs font-semibold text-fg">Identity providers</h3>
              <ListRows aria-label="Identity providers">
                {configs.map((c) => (
                  <ListRow
                    key={c.id}
                    title={c.provider_name}
                    sub={`${c.provider_type.toUpperCase()}${c.domains && c.domains.length > 0 ? ` · ${c.domains.join(', ')}` : ''}`}
                    meta={
                      <Badge className={REGISTRATION_TONE[c.registration_status]}>
                        {REGISTRATION_LABEL[c.registration_status] ?? c.registration_status}
                      </Badge>
                    }
                    actions={
                      c.registration_status !== 'disabled' && (
                        <Btn kind="destructive"
                          size="sm"
                          variant="ghost"
                          onClick={() => setPendingDisconnect(c)}
                          disabled={disconnecting === c.id}
                          loading={disconnecting === c.id}
                        >
                          Disconnect
                        </Btn>
                      )
                    }
                    // What went wrong is seen without a click.
                    defaultOpen={Boolean(c.registration_error)}
                    toggleLabel={`Details of ${c.provider_name}`}
                    detail={
                      <div className="space-y-0.5 text-xs text-fg-secondary wrap-anywhere">
                        {c.registration_error && <p className="text-danger">{c.registration_error}</p>}
                        {/* OIDC rows keep the issuer in metadata_url and the client ID in entity_id. */}
                        {c.provider_type === 'oidc' && c.metadata_url && <p>Issuer: {c.metadata_url}</p>}
                        {c.provider_type === 'oidc' && c.entity_id && <p>Client ID: {c.entity_id}</p>}
                        <p>Provider ID: {c.sso_provider_id ?? 'none yet'}</p>
                      </div>
                    }
                  />
                ))}
              </ListRows>
            </Card>
          )}
          </div>

          <SsoDomainsCard onChanged={reloadStats} />

          <Card className="p-3 space-y-3">
            <h3 className="text-xs font-semibold text-fg-secondary">
              Add an identity provider
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <SelectField className="min-h-9"
                label="Provider type"
                helpId="sso.provider_type"
                value={form.providerType}
                onChange={(e) => setForm({ ...form, providerType: e.currentTarget.value })}
              >
                <option value="saml">SAML 2.0 (self-service)</option>
                <option value="oidc">OpenID Connect (saved only, needs Supabase support)</option>
              </SelectField>
              <Input
                label="Provider name"
                placeholder="e.g. Okta"
                value={form.providerName}
                onChange={(e) => setForm({ ...form, providerName: e.target.value })}
              />
              {form.providerType === 'saml' ? (
                <>
                  <Input
                    label="Metadata URL"
                    helpId="sso.metadata_url"
                    placeholder="Required"
                    value={form.metadataUrl}
                    onChange={(e) => setForm({ ...form, metadataUrl: e.target.value })}
                  />
                  <Input
                    label="Entity ID"
                    helpId="sso.entity_id"
                    placeholder="Optional, parsed from metadata"
                    value={form.entityId}
                    onChange={(e) => setForm({ ...form, entityId: e.target.value })}
                  />
                </>
              ) : (
                <>
                  <Input
                    label="Issuer URL"
                    placeholder="https://accounts.google.com"
                    value={form.issuerUrl}
                    onChange={(e) => setForm({ ...form, issuerUrl: e.target.value })}
                  />
                  <Input
                    label="Client ID"
                    placeholder="your-client-id"
                    value={form.clientId}
                    onChange={(e) => setForm({ ...form, clientId: e.target.value })}
                  />
                  {/* Text walls round 3 regression: the warning stays on screen as one line. */}
                  <HelpNote lead={<>Don&rsquo;t paste the client secret here: give it to Supabase support when they ask.</>} className="text-xs text-warn" label="What is saved">Mushi Mushi saves the issuer and client ID for your support ticket.</HelpNote>
                </>
              )}
              <Input
                label="Email domains"
                helpId="sso.allowed_domains"
                placeholder="acme.com, acme.io"
                value={form.domains}
                onChange={(e) => setForm({ ...form, domains: e.target.value })}
                className="sm:col-span-2"
              />
            </div>
            <Btn kind="save" glyph="plus" onClick={addProvider} disabled={submitting} loading={submitting}>
              Add provider
            </Btn>
            <p className="text-xs text-fg-faint">
              {form.providerType === 'saml'
                ? 'Mushi Mushi registers the provider, then shows the ACS URL and Entity ID to paste into it.'
                : 'Mushi Mushi cannot register OpenID Connect by itself. This saves the issuer and client ID, so you can quote them in a Supabase support ticket. To set it up on your own, use SAML 2.0.'}
            </p>
          </Card>

          {lastRegister?.status === 'registered' && (
            <Card className="p-3 border border-ok/30 bg-ok-muted/20 space-y-2">
              <h3 className="text-xs font-semibold text-ok">
                Provider registered. Finish the setup on its side.
              </h3>
              <p className="text-xs text-fg-secondary">
                Paste these values into your identity provider so it can post SAML responses back to
                Supabase Auth.
              </p>
              <div className="grid grid-cols-1 gap-2">
                {lastRegister.acsUrl && (
                  <div className="space-y-1">
                    <div className="text-3xs font-semibold text-fg-secondary">
                      ACS URL (Reply URL)
                    </div>
                    <CodeValue value={lastRegister.acsUrl} tone="url" />
                  </div>
                )}
                {lastRegister.entityId && (
                  <div className="space-y-1">
                    <div className="text-3xs font-semibold text-fg-secondary">
                      Audience / Entity ID
                    </div>
                    <CodeValue value={lastRegister.entityId} tone="hash" />
                  </div>
                )}
                {lastRegister.providerId && (
                  <div className="space-y-1">
                    <div className="text-3xs font-semibold text-fg-secondary">
                      Supabase provider id
                    </div>
                    <CodeValue value={lastRegister.providerId} tone="id" />
                  </div>
                )}
              </div>
            </Card>
          )}

        </>
      )}
      </PanelGroup>

      {pendingDisconnect && (
        <ConfirmDialog confirmKind="destructive"
          title={`Disconnect ${pendingDisconnect.provider_name}?`}
          body="Existing logged-in sessions remain valid until they expire, but new SSO logins will fail until the provider is re-registered. Stored metadata is wiped."
          confirmLabel="Disconnect"
          cancelLabel="Keep connected"
          tone="danger"
          loading={disconnecting === pendingDisconnect.id}
          onConfirm={() => void confirmDisconnectProvider()}
          onCancel={() => {
            if (disconnecting !== pendingDisconnect.id) setPendingDisconnect(null);
          }}
        />
      )}
    </div>
  );
}
