import { useState } from 'react';
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { apiFetch } from '../lib/supabase';
import { usePageData } from '../lib/usePageData';
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import {
  Btn,
  CodeValue,
  Input,
  Section,
  SelectField,
} from '../components/ui';
import { NumbersUnread } from '../components/ui/numbers-unread';
import { DeveloperDetails } from '../components/ui/DeveloperDetails';
import { StatusPill, type RunStatus } from '../components/signal/StatusMark';
import { TableSkeleton } from '../components/skeletons/TableSkeleton';
import { useToast } from '../lib/toast';
import { useEntitlements } from '../lib/useEntitlements';
import { UpgradePrompt } from '../components/billing/UpgradePrompt';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SsoStatus } from '../components/sso/SsoStatus';
import { SsoReadout } from '../components/sso/SsoReadout';
import { SsoDomainsCard } from '../components/sso/SsoDomainsCard';
import type { SsoStats } from '../components/sso/types';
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

const REGISTRATION_MARK: Record<string, RunStatus> = {
  registered: 'passed',
  pending: 'waiting',
  failed: 'failed',
  disabled: 'idle',
  manual_required: 'waiting',
};

const REGISTRATION_LABEL: Record<string, string> = {
  registered: 'Registered',
  pending: 'Pending',
  failed: 'Failed',
  disabled: 'Disconnected',
  manual_required: 'Waits for Supabase support',
};

export function SsoPage() {
  const { data, loading, error, reload } = usePageData<{ configs: SsoConfig[] }>('/v1/admin/sso');
  const { data: stats, error: statsError, reload: reloadStats } = usePageData<SsoStats>('/v1/admin/sso/stats');
  const configs = data?.configs ?? [];
  const [form, setForm] = useState({
    providerType: 'saml',
    providerName: '',
    metadataUrl: '',
    domains: '',
    clientId: '',
    issuerUrl: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [lastRegister, setLastRegister] = useState<RegisterResult | null>(null);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [pendingDisconnect, setPendingDisconnect] = useState<SsoConfig | null>(null);
  const toast = useToast();
  const entitlements = useEntitlements();
  const ssoUnlocked = entitlements.has('sso');
  // Owners and admins of the team add and disconnect providers (sso-audit.ts). The domains card makes
  // this read too, so it costs nothing more; until it answers, the server decides.
  const { data: team } = usePageData<{ canManage?: boolean }>('/v1/admin/sso/domains');
  const mayManage = entitlements.canEditProject !== false && team?.canManage !== false;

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
      setAdding(false);
      setForm({
        providerType: 'saml',
        providerName: '',
        metadataUrl: '',
            domains: '',
        clientId: '',
        issuerUrl: '',
      });
      reload();
      reloadStats();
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
      reloadStats();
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
        helpHowToUse="On Mushi Mushi Cloud, single sign-on is set up on request: write to us first. Then add your IdP's metadata URL below, then paste the ACS URL and Entity ID we return into your IdP; they stay on its row. Prove each email domain with a DNS TXT record, then test with a non-admin user from the sign-in page (Sign in with SSO). Mushi Mushi does not offer SCIM: invite people from Team, or remove them there. OpenID Connect is only saved: Supabase support has to register it."
      />

      <PanelGroup>
      {!ssoUnlocked && !entitlements.loading && (
        <UpgradePrompt flag="sso" currentPlan={entitlements.planName} />
      )}

      {/* The stats before they answer are not "no app" or "no providers" (Screens check r8). */}
      {!ssoUnlocked ? null : stats ? <SsoStatus stats={stats} /> : <NumbersUnread what="how single sign-on stands" failed={Boolean(statsError)} onRetry={reloadStats} />}

      <ReadOnlyLine />

      {ssoUnlocked && stats?.hasAnyProject !== false && (
        <>
          <div id="sso-providers" className="scroll-mt-16" data-first-section="">
          <Section
            title="Identity providers"
            action={mayManage && !adding && !loading && !error ? (
              <Btn kind="open" glyph="plus" size="sm" variant={configs.length === 0 ? 'primary' : 'ghost'} onClick={() => setAdding(true)} data-testid="sso-add">Add a provider</Btn>
            ) : undefined}
          >
          {loading ? (
            <TableSkeleton rows={2} columns={3} showFilters={false} label="Loading SSO providers" />
          ) : error ? (
            <PageLoadError error={error} resource="SSO configs" onRetry={reload} />
          ) : configs.length === 0 ? (
            <p className="text-sm text-fg-secondary">None yet. Until one is registered, everybody signs in with email and password.</p>
          ) : (
              <ListRows aria-label="Identity providers">
                {configs.map((c) => (
                  <ListRow
                    key={c.id}
                    title={c.provider_name}
                    sub={`${c.provider_type.toUpperCase()}${c.domains && c.domains.length > 0 ? ` · ${c.domains.join(', ')}` : ''}`}
                    meta={
                      <StatusPill status={REGISTRATION_MARK[c.registration_status] ?? 'idle'} label={REGISTRATION_LABEL[c.registration_status] ?? c.registration_status} />
                    }
                    actions={
                      mayManage && c.registration_status !== 'disabled' && (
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
                      <div className="space-y-2 text-sm text-fg-secondary wrap-anywhere">
                        {c.registration_error && <p className={c.registration_status === 'failed' ? 'text-danger-foreground' : 'text-fg'}>{c.registration_error}</p>}
                        {/* OIDC rows keep the issuer in metadata_url and the client ID in entity_id. */}
                        {c.provider_type === 'oidc' ? (
                          <>
                            {c.metadata_url && <p>Issuer: {c.metadata_url}</p>}
                            {c.entity_id && <p>Client ID: {c.entity_id}</p>}
                          </>
                        ) : c.registration_status === 'registered' ? (
                          <PasteIntoProvider name={c.provider_name} acsUrl={c.acs_url} />
                        ) : null}
                        <p>Provider ID: {c.sso_provider_id ?? 'none yet'}</p>
                      </div>
                    }
                  />
                ))}
              </ListRows>
          )}
          </Section>
          </div>

          {lastRegister?.status === 'registered' && (
            <Section title="Registered. One step is left, in your provider">
              <PasteIntoProvider name="your identity provider" acsUrl={lastRegister.acsUrl ?? null} />
            </Section>
          )}

          {mayManage && adding ? <Section title="Add a provider" action={<Btn kind="open" glyph="cross" size="sm" variant="ghost" onClick={() => setAdding(false)}>Close</Btn>}>
            <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <SelectField className="min-h-9"
                label="Provider type"
                helpId="sso.provider_type"
                value={form.providerType}
                onChange={(e) => setForm({ ...form, providerType: e.currentTarget.value })}
              >
                <option value="saml">SAML 2.0</option>
                <option value="oidc">OpenID Connect (saved only, needs Supabase support)</option>
              </SelectField>
              <Input
                label="Provider name"
                placeholder="e.g. Okta"
                value={form.providerName}
                onChange={(e) => setForm({ ...form, providerName: e.target.value })}
              />
              {form.providerType === 'saml' ? (
                <Input
                  label="Metadata URL"
                  helpId="sso.metadata_url"
                  placeholder="Required"
                  value={form.metadataUrl}
                  onChange={(e) => setForm({ ...form, metadataUrl: e.target.value })}
                />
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
            {/* Some providers ask for this address before they give out their metadata URL. */}
            {form.providerType === 'saml' && stats?.defaultAcsUrl ? (
              <LabelledValue label="If your provider asks for the ACS URL (Reply URL) first" value={stats.defaultAcsUrl} />
            ) : null}
            <Btn kind="save" glyph="plus" onClick={addProvider} disabled={submitting} loading={submitting}>
              Add provider
            </Btn>
            <p className="max-w-reading text-sm text-fg-secondary">
              {form.providerType === 'saml'
                ? 'Mushi Mushi registers the provider, then shows the ACS URL and Entity ID to paste into it.'
                : 'Mushi Mushi cannot register OpenID Connect by itself. This saves the issuer and client ID, so you can quote them in a Supabase support ticket. The type that works is SAML 2.0.'}
            </p>
            </div>
          </Section> : !mayManage && entitlements.canEditProject ? (
            <p className="text-sm text-fg-secondary">An owner or admin of your team can add or disconnect a provider.</p>
          ) : null}

          <SsoDomainsCard onChanged={reloadStats} />

          {stats?.projectId ? (
            <DeveloperDetails storageKey="sso" projectId={stats.projectId}>
              <SsoReadout />
            </DeveloperDetails>
          ) : null}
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

/** A value to copy, under the words that say what it is. */
function LabelledValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <p className="text-sm text-fg-secondary">{label}</p>
      <CodeValue value={value} tone="url" />
    </div>
  );
}

/**
 * Our own Entity ID (the audience), which stands beside the reply URL:
 * https://supabase.com/docs/guides/auth/enterprise-sso/auth-sso-saml. The `entity_id` a row or a new
 * registration carries is the provider's, read from its metadata: pasted back there, no sign-in works.
 */
export function ownEntityId(acsUrl: string | null): string | null {
  return acsUrl?.endsWith('/sso/saml/acs') ? acsUrl.replace(/acs$/, 'metadata') : null;
}

/** What the identity provider needs to know about us: without it nobody can sign in through it. */
function PasteIntoProvider({ name, acsUrl }: { name: string; acsUrl: string | null }) {
  if (!acsUrl) return null;
  const entityId = ownEntityId(acsUrl);
  return (
    <div className="space-y-2" data-testid="sso-paste">
      <p className="text-sm text-fg-secondary">Paste these values into {name} so it can post SAML responses back to Supabase Auth.</p>
      <LabelledValue label="ACS URL (Reply URL)" value={acsUrl} />
      {entityId ? <LabelledValue label={`Audience / Entity ID to paste into ${name}`} value={entityId} /> : null}
      <p className="text-sm text-fg-secondary">Then sign in once as somebody who is not an admin.</p>
    </div>
  );
}
