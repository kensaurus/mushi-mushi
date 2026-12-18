import { WebPlugin } from '@capacitor/core';
import {
  DEFAULT_API_ENDPOINT,
  captureEnvironment,
  claimReporterToken,
  createApiClient,
  getReporterToken,
  parseIdentityToken,
  resetReporterToken,
  unconfirmReporter,
  reporterSettled,
  type MushiApiClient,
  type MushiReport,
  type MushiReportCategory,
} from '@mushi-mushi/core';

import type {
  MushiCapacitorBreadcrumb,
  MushiCapacitorPlugin,
  MushiCapacitorPluginConfig,
  MushiCapacitorReport,
  MushiCapacitorUser,
} from './definitions';

/** Thrown when a plugin method is called before `configure()`. */
class MushiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MushiConfigError';
  }
}

const ENDPOINT_HINT = 'Call MushiMushi.configure({ projectId, apiKey }) first.';

/**
 * Web fallback for the Capacitor plugin. Reuses the canonical
 * `@mushi-mushi/core` API client so behaviour matches the web SDK exactly
 * when the app is run in a browser preview (`ionic serve`).
 *
 * Native iOS/Android implementations override every method via the
 * Capacitor bridge; this class is only used when no native bridge exists.
 */
export class WebMushi extends WebPlugin implements MushiCapacitorPlugin {
  // NOTE: do not name this `config` — `WebPlugin` exposes its own `config`
  // field (`WebPluginConfig | undefined`) and TS rejects the type clash.
  private pluginConfig: MushiCapacitorPluginConfig | null = null;
  private apiClient: MushiApiClient | null = null;
  private currentUser: MushiCapacitorUser | null = null;
  /** Signed end-user identity JWT (set via identifyWithToken); verified server-side. */
  private userToken: string | null = null;

  async configure(options: MushiCapacitorPluginConfig): Promise<void> {
    this.pluginConfig = options;
    this.apiClient = this.buildClient(options);
  }

  /**
   * `endpoint` defaults to the hosted Mushi API, the same default as
   * `@mushi-mushi/web`. Without it the web fallback used to throw on every
   * report() (Mushi report edb1cf36).
   */
  private buildClient(cfg: MushiCapacitorPluginConfig): MushiApiClient {
    return createApiClient({
      projectId: cfg.projectId,
      apiKey: cfg.apiKey,
      apiEndpoint: cfg.endpoint ?? DEFAULT_API_ENDPOINT,
      getUserToken: () => this.userToken,
    });
  }

  async report(payload: MushiCapacitorReport): Promise<{ accepted: boolean }> {
    const cfg = this.pluginConfig;
    if (!cfg) return { accepted: false };

    const client = this.apiClient;
    if (!client) {
      throw new MushiConfigError('Mushi is not configured. ' + ENDPOINT_HINT);
    }

    const environment = captureEnvironment();
    const report: MushiReport = {
      id: crypto.randomUUID(),
      projectId: cfg.projectId,
      description: payload.description,
      category: ((payload.category as MushiReportCategory | undefined) ?? 'bug') as MushiReportCategory,
      createdAt: new Date().toISOString(),
      metadata: {
        ...payload.metadata ?? {},
        ...(this.currentUser ? { user: this.currentUser } : {}),
      },
      environment,
      reporterToken: (await reporterSettled(cfg.projectId), getReporterToken(cfg.projectId)),
      // Only an image the app showed the reporter (see `captureScreenshot()`).
      ...(payload.screenshot?.startsWith('data:image/') ? { screenshotDataUrl: payload.screenshot } : {}),
    };

    const res = await client.submitReport(report);
    if (res.ok) {
      this.notifyListeners('reportSubmitted', {
        ...payload,
        context: environment,
      });
    }
    return { accepted: res.ok };
  }

  async captureScreenshot(): Promise<{ image: string | null }> {
    if (typeof document === 'undefined') {
      return { image: null };
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        console.warn('[MushiMushi] captureScreenshot: 2d canvas context unavailable');
        return { image: null };
      }
      // The Canvas API cannot capture cross-origin DOM content; this produces
      // a blank frame for most pages. Apps wanting real screenshots should
      // add html2canvas or dom-to-image-more as a direct dependency and call
      // it before invoking report().
      return { image: canvas.toDataURL('image/png') };
    } catch {
      console.warn('[MushiMushi] captureScreenshot failed; returning null');
      return { image: null };
    }
  }

  async showWidget(): Promise<void> {
    // Web fallback: the host app should render its own report form using the
    // standard web SDK. We just emit a no-op event so devs can detect this.
    this.notifyListeners('widgetRequested', {});
  }

  async setUser(payload: { user: MushiCapacitorUser | null }): Promise<void> {
    if (payload.user?.id) this.claim('i', payload.user.id);
    else if (this.currentUser) this.forget();
    this.currentUser = payload.user;
  }

  /** The reporter token opens one person's reports: a new one on sign-out and for a different person. */
  private claim(kind: 'i' | 't', id: string): void {
    const projectId = this.pluginConfig?.projectId;
    if (projectId && claimReporterToken(projectId, kind, id)) this.userToken = this.currentUser = null;
  }

  private forget(): void {
    if (this.pluginConfig) resetReporterToken(this.pluginConfig.projectId);
    this.userToken = this.currentUser = null;
  }

  async identifyWithToken(payload: { token: string | null }): Promise<void> {
    const token = payload.token && typeof payload.token === 'string' ? payload.token : null;
    const sub = token ? parseIdentityToken(token)?.sub : null;
    if (sub) this.claim('t', sub);
    // A failed refresh or a sign-out: the reports close until a sign-in names this person again.
    else if (!token && this.pluginConfig) {
      unconfirmReporter(this.pluginConfig.projectId);
      this.currentUser = null;
    }
    this.userToken = token;
    // Rebuild the API client so the signed token rides on every request via
    // the X-Mushi-User-Token header (verified server-side).
    const cfg = this.pluginConfig;
    if (cfg) this.apiClient = this.buildClient(cfg);
  }

  async setMetadata(): Promise<void> {
    // Native-only bridge. Browser previews should pass metadata through the
    // standard web SDK instead.
  }

  async flushQueue(): Promise<{ delivered: number }> {
    // The web `createApiClient` retries internally — there is no separate
    // offline queue on the web path. Native platforms flush their SQLite
    // queue here; the web fallback always reports zero.
    return { delivered: 0 };
  }

  async addBreadcrumb(_crumb: MushiCapacitorBreadcrumb): Promise<void> {
    // Web fallback: breadcrumbs are managed by the @mushi-mushi/web SDK on
    // the browser side. No-op here so cross-platform calls don't throw.
  }

  async getBreadcrumbs(): Promise<{ breadcrumbs: MushiCapacitorBreadcrumb[] }> {
    return { breadcrumbs: [] };
  }

  async listMyReports(): Promise<{ reports: Array<Record<string, unknown>> }> {
    const client = this.apiClient;
    const cfg = this.pluginConfig;
    if (!client || !cfg) throw new MushiConfigError('Mushi is not configured. ' + ENDPOINT_HINT);
    const result = await client.listReporterReports(getReporterToken(cfg.projectId));
    return { reports: (result.data?.reports ?? []) as unknown as Array<Record<string, unknown>> };
  }

  async listMyComments(options: { reportId: string }): Promise<{ comments: Array<Record<string, unknown>> }> {
    const client = this.apiClient;
    const cfg = this.pluginConfig;
    if (!client || !cfg) throw new MushiConfigError('Mushi is not configured. ' + ENDPOINT_HINT);
    const result = await client.listReporterComments(options.reportId, getReporterToken(cfg.projectId));
    return { comments: (result.data?.comments ?? []) as unknown as Array<Record<string, unknown>> };
  }

  async replyToReport(options: {
    reportId: string;
    body?: string;
    feedbackSignal?: string;
  }): Promise<{ comment?: Record<string, unknown>; feedback?: Record<string, unknown> }> {
    const client = this.apiClient;
    const cfg = this.pluginConfig;
    if (!client || !cfg) throw new MushiConfigError('Mushi is not configured. ' + ENDPOINT_HINT);
    const result = await client.replyToReporterReport(
      options.reportId,
      getReporterToken(cfg.projectId),
      options.body ?? '',
      options.feedbackSignal,
    );
    return {
      comment: result.data?.comment as Record<string, unknown> | undefined,
      feedback: result.data?.feedback as Record<string, unknown> | undefined,
    };
  }

  async reopenReport(options: { reportId: string; note?: string }): Promise<{ outcome: Record<string, unknown> }> {
    const client = this.apiClient;
    const cfg = this.pluginConfig;
    if (!client || !cfg) throw new MushiConfigError('Mushi is not configured. ' + ENDPOINT_HINT);
    const result = await client.reopenReporterReport(options.reportId, getReporterToken(cfg.projectId), options.note);
    return { outcome: (result.data?.outcome ?? {}) as Record<string, unknown> };
  }
}
