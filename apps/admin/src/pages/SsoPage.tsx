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
  Loading,
} from '../components/ui';
import { TableSkeleton } from '../components/skeletons/TableSkeleton';
import { useToast } from '../lib/toast';
import { selectedTeamEntitlement, teamPlanFromEntitlements } from '../lib/accountPlan';
import { TeamPlanError, TeamPlanNextStep } from '../components/TeamPlanNextStep';
import { useEntitlements } from '../lib/useEntitlements';
import { useActiveOrgId } from '../components/OrgSwitcher';
import { UpgradePrompt } from '../components/billing/UpgradePrompt';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SsoProtocolGuide } from '../components/sso/SsoProtocolGuide';
import { SsoStatusBanner } from '../components/sso/SsoStatusBanner';
import { SsoSnapshotStrip } from '../components/sso/SsoSnapshotStrip';
import { SsoReadout } from '../components/sso/SsoReadout';
import { SsoDomainsCard } from '../components/sso/SsoDomainsCard';
import { EMPTY_SSO_STATS, type SsoStats } from '../components/sso/types';
import { CHIP_TONE } from '../lib/chipTone'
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
  const activeOrgId = useActiveOrgId();
  // The lock and the plan name are this team's entitlements. The active app's
  // billing plan is a different scope and is not used here.
  const teamPlan = teamPlanFromEntitlements(entitlements, activeOrgId, null);
  const agreement = selectedTeamEntitlement(entitlements, activeOrgId);
  const ssoUnlocked = agreement === 'match' && teamPlan.source === 'server' && teamPlan.sso === true;
  const showUpgrade = agreement === 'match' && teamPlan.source === 'server' && teamPlan.sso !== true;
  const currentPlan = teamPlan.displayName ?? entitlements.planName;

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
        title="SSO Configuration"

        helpTitle="About SSO"
        helpWhatIsIt="Single Sign-On lets your team log in via your corporate identity provider (Okta, Azure AD, Google Workspace, etc.) instead of email + password."
        helpUseCases={[
          'Centrally enforce MFA, password policy, and offboarding',
          'Send people with your email domain to your identity provider',
          'Pass an enterprise security review (SAML 2.0)',
        ]}
        helpHowToUse="SAML 2.0 is the supported flow today: add your IdP's metadata URL below, then paste the ACS URL and Entity ID we return into your IdP. Prove each email domain with a DNS TXT record, then test with a non-admin user from the sign-in page (Sign in with SSO). Mushi does not offer SCIM: invite people from Team, or remove them there. OIDC is recorded for audit but cannot be auto-registered — it requires Supabase enterprise tier; contact support if you need it."
      />

      {/* Locked plan: the upgrade panel below is the page. A status banner with its own
          "View plans" and four zero tiles ("GoTrue registration state") on top of it said
          the same thing three times (audit 2026-11-21). */}
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            show: ssoUnlocked,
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

      {ssoUnlocked && (
        <SsoReadout
          stats={stats}
          fetchedAt={statsFetchedAt}
          isValidating={statsValidating}
        />
      )}

      {agreement === 'pending' && <Loading text="Loading this team's plan…" />}
      {(agreement === 'error' || teamPlan.source === 'error') && agreement !== 'pending' && (
        <TeamPlanError onRetry={entitlements.reload} />
      )}
      {agreement === 'other' && <TeamPlanNextStep organizationId={entitlements.organizationId} />}

      {showUpgrade && (
        <UpgradePrompt flag="sso" currentPlan={currentPlan} />
      )}

      {ssoUnlocked && (
        <>
          <Card className="p-3 space-y-3">
            <h3 className="text-xs font-semibold text-fg-secondary">
              Add Identity Provider
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <SelectField
                label="Provider type"
                helpId="sso.provider_type"
                value={form.providerType}
                onChange={(e) => setForm({ ...form, providerType: e.currentTarget.value })}
              >
                <option value="saml">SAML 2.0 (self-service)</option>
                <option value="oidc">OpenID Connect (saved for audit — requires Supabase support)</option>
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
                  <p className="col-span-2 text-xs text-fg-secondary">
                    Mushi Mushi saves the issuer and client ID for your support ticket. Don&rsquo;t paste the client
                    secret here: give it to Supabase support directly when they ask for it.
                  </p>
                </>
              )}
              <Input
                label="Email domains"
                helpId="sso.allowed_domains"
                placeholder="acme.com, acme.io"
                value={form.domains}
                onChange={(e) => setForm({ ...form, domains: e.target.value })}
                className="col-span-2"
              />
            </div>
            <Btn kind="save" glyph="plus" onClick={addProvider} disabled={submitting} loading={submitting}>
              Add Provider
            </Btn>
            <p className="text-2xs text-fg-faint">
              {form.providerType === 'saml'
                ? 'On submit, Mushi Mushi calls the Supabase Auth Admin API to register the SAML provider. We surface the resulting ACS URL + Entity ID below for you to paste into your IdP.'
                : 'OIDC providers are stored for audit but Mushi Mushi cannot auto-register them — Supabase\u2019s GoTrue Admin API does not yet expose an OIDC endpoint. Submitting saves the issuer and client ID so you can quote them in a Supabase support ticket. For a fully self-service flow today, use SAML 2.0.'}
            </p>
          </Card>

          <SsoDomainsCard onChanged={reloadStats} />

          {lastRegister?.status === 'registered' && (
            <Card className="p-3 border border-ok/30 bg-ok-muted/20 space-y-2">
              <h3 className="text-xs font-semibold text-ok">
                Provider registered — finish IdP setup
              </h3>
              <p className="text-2xs text-fg-secondary">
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

          <div id="sso-providers" className="scroll-mt-16">
          {loading ? (
            <TableSkeleton rows={4} columns={4} showFilters={false} label="Loading SSO providers" />
          ) : error ? (
            <PageLoadError error={error} resource="SSO configs" onRetry={reload} />
          ) : configs.length === 0 ? (
            <EmptyState
              title="No identity providers configured"
              description="Add a provider above. Until at least one is registered, all admins continue to log in via email and password."
            />
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-fg-muted border-b border-edge">
                    <th className="text-left py-1.5 px-3 font-medium">Provider</th>
                    <th className="text-left py-1.5 px-3 font-medium">Type</th>
                    <th className="text-left py-1.5 px-3 font-medium">Domains</th>
                    <th className="text-left py-1.5 px-3 font-medium">Status</th>
                    <th className="text-left py-1.5 px-3 font-medium">Provider ID</th>
                    <th className="text-right py-1.5 px-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {configs.map((c) => (
                    <tr key={c.id} className="border-b border-edge-subtle align-top">
                      <td className="py-1.5 px-3 text-fg-secondary">
                        <div>{c.provider_name}</div>
                        {c.provider_type === 'oidc' && (c.metadata_url || c.entity_id) && (
                          // OIDC rows keep the issuer in metadata_url and the client ID in entity_id.
                          <div className="mt-0.5 text-2xs text-fg-muted break-words max-w-xs">
                            {c.metadata_url && <div>Issuer: {c.metadata_url}</div>}
                            {c.entity_id && <div>Client ID: {c.entity_id}</div>}
                          </div>
                        )}
                        {c.registration_error && (
                          <div
                            className="text-2xs text-danger mt-0.5 break-words max-w-xs"
                            title={c.registration_error}
                          >
                            {c.registration_error}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-fg-muted uppercase font-mono">
                        {c.provider_type}
                      </td>
                      <td className="py-1.5 px-3 text-fg-muted font-mono text-2xs">
                        {c.domains && c.domains.length > 0 ? c.domains.join(', ') : '—'}
                      </td>
                      <td className="py-1.5 px-3">
                        <Badge className={REGISTRATION_TONE[c.registration_status]}>
                          {c.registration_status}
                        </Badge>
                      </td>
                      <td className="py-1.5 px-3 text-fg-muted font-mono text-2xs wrap-anywhere">
                        {c.sso_provider_id ?? '—'}
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        {c.registration_status !== 'disabled' && (
                          <Btn kind="destructive"
                            size="sm"
                            variant="ghost"
                            onClick={() => setPendingDisconnect(c)}
                            disabled={disconnecting === c.id}
                            loading={disconnecting === c.id}
                          >
                            Disconnect
                          </Btn>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          </div>
        </>
      )}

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
