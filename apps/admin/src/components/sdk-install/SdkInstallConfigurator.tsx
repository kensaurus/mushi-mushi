import { ConfigHelp } from '../ConfigHelp'
import { AccentField } from './AccentField'
import { DetailRows } from '../ui/fields'
import { MUSHI_COPY } from '@mushi-mushi/core'
import { SELECTED_TONE, SELECTED_TONE_IDLE } from '../../lib/chipTone'
import {
  DEFAULT_SDK_CONFIG,
  isMobileFramework,
  isServerFramework,
  type BannerPosition,
  type BannerVariant,
  type Framework,
  type ScreenshotMode,
  type SdkPreviewConfig,
  type WidgetPosition,
  type WidgetTheme,
  type WidgetTrigger,
} from '../../lib/sdkSnippets'

const POSITIONS: WidgetPosition[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
const THEMES: WidgetTheme[] = ['auto', 'light', 'dark', 'inherit']

const THEME_TITLE: Record<WidgetTheme, string> = {
  auto: "Follows the visitor's system light/dark setting",
  light: 'Always light',
  dark: 'Always dark',
  inherit: "Follows your page's own light/dark class or color-scheme",
}

/** ADR 0068: an explicit value in the app's code beats the console. */
const CODE_WINS = "If your app's code sets this, your code's value wins."
const SCREENSHOT_MODES: ScreenshotMode[] = ['on-report', 'auto', 'off']
const NATIVE_TRIGGER_MODES = ['shake', 'button', 'both', 'none'] as const

const POSITION_LABEL: Record<WidgetPosition, string> = {
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
}

const SCREENSHOT_LABEL: Record<ScreenshotMode, string> = {
  'on-report': 'When report opens',
  auto: 'Always',
  off: 'Never',
}

const LAUNCHERS: ReadonlyArray<{ value: WidgetTrigger; label: string; hint: string }> = [
  { value: 'banner',   label: 'Header banner',          hint: 'A slim strip pinned to the top (or bottom) of the viewport. Less obtrusive than a FAB.' },
  { value: 'attach',   label: 'Attach to my button',    hint: 'Your button opens the reporter. No floating stamp.' },
  { value: 'auto',     label: 'Floating stamp (FAB)',    hint: 'SDK renders a bug-stamp in the chosen corner on desktop, and a slim edge tab on phones.' },
  { value: 'edge-tab', label: 'Edge tab',               hint: 'A slim tab flush with the screen edge on every screen size. Visitors can drag it along the edge.' },
  { value: 'manual',   label: 'Headless (manual)',       hint: 'Use <MushiTrigger> anywhere in your JSX.' },
  // The server already stores 'hidden'; without an option here a
  // project set to it showed no selected mode (QA bug 121).
  { value: 'hidden',   label: 'Hidden',                  hint: 'No launcher at all. Open the reporter from code with Mushi.open().' },
]

/** The saved settings in words, for whoever may not change them. */
export function SdkSavedSettings({ config, enabled }: { config: SdkPreviewConfig; enabled: boolean }) {
  const { capture } = config
  const sent = [capture.console && 'console logs', capture.network && 'network calls', capture.performance && 'performance', capture.elementSelector && 'the picked element'].filter(Boolean)
  return (
    <DetailRows
      items={[
        { label: 'Served to your app', value: enabled ? 'Yes, at startup' : 'No, it keeps its own settings' },
        { label: 'Position', value: POSITION_LABEL[config.position] },
        { label: 'Theme', value: THEME_TITLE[config.theme], wrap: true },
        { label: 'Launcher', value: LAUNCHERS.find((l) => l.value === config.trigger)?.label ?? config.trigger },
        ...(config.triggerText ? [{ label: 'Its text', value: config.triggerText }] : []),
        { label: 'Brand colour', value: config.accent || 'Matches your site', mono: Boolean(config.accent) },
        { label: 'Screenshot', value: SCREENSHOT_LABEL[capture.screenshot] },
        { label: 'Sent with a report', value: sent.length > 0 ? sent.join(', ') : 'Nothing extra' },
      ]}
    />
  )
}

export function SdkInstallConfigurator({
  config,
  enabled,
  framework,
  onEnabledChange,
  onChange,
  lockInCode = false,
  onLockInCodeChange,
}: {
  config: SdkPreviewConfig
  enabled: boolean
  framework: Framework
  onEnabledChange: (next: boolean) => void
  onChange: (next: SdkPreviewConfig) => void
  /** "Lock these settings in my code": bake the choices into the web snippet. */
  lockInCode?: boolean
  onLockInCodeChange?: (next: boolean) => void
}) {
  function update<K extends keyof SdkPreviewConfig>(k: K, v: SdkPreviewConfig[K]) {
    onChange({ ...config, [k]: v })
  }

  function updateCapture<K extends keyof SdkPreviewConfig['capture']>(k: K, v: SdkPreviewConfig['capture'][K]) {
    onChange({ ...config, capture: { ...config.capture, [k]: v } })
  }

  function updateNative<K extends keyof SdkPreviewConfig['native']>(k: K, v: SdkPreviewConfig['native'][K]) {
    onChange({ ...config, native: { ...config.native, [k]: v } })
  }

  return (
    <div className="space-y-3 text-2xs">
      {/* A row, not a box inside the install card (round-3 review, 2026-11-19). */}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onEnabledChange(e.target.checked)}
          className="mt-0.5 h-3 w-3 accent-brand"
        />
        <span>
          <span className="block text-fg-secondary font-medium">Serve runtime config</span>
          <span className="block text-fg-faint mt-0.5">
            Turn off to make installed SDKs ignore saved console settings and keep their local bootstrap defaults.
          </span>
        </span>
      </label>

      {/* Position 4-corner picker */}
      <fieldset>
        <legend className="text-2xs text-fg-secondary font-semibold mb-1 inline-flex items-center gap-1">
          Position
          <ConfigHelp helpId="sdk-install.position" />
        </legend>
        {/* Each corner says which corner it is; four blank boxes named nothing (round-3 review). */}
        <div
          className="grid grid-cols-2 gap-1 w-48"
          role="radiogroup"
          aria-label="Widget position"
        >
          {POSITIONS.map((pos) => (
            <button
              key={pos}
              type="button"
              role="radio"
              aria-checked={config.position === pos}
              aria-label={POSITION_LABEL[pos]}
              onClick={() => update('position', pos)}
              className={`rounded-sm border px-2 py-1 text-2xs transition-opacity ${
                config.position === pos ? SELECTED_TONE : SELECTED_TONE_IDLE
              }`}
            >
              {POSITION_LABEL[pos]}
            </button>
          ))}
        </div>
      </fieldset>

      {!isMobileFramework(framework) && (
        <fieldset>
          <legend className="text-2xs text-fg-secondary font-semibold mb-1 inline-flex items-center gap-1">
            Trigger mode
            <ConfigHelp helpId="sdk-install.trigger_mode" />
          </legend>
          {/* 3-option chooser — recommended order mirrors the plan's guidance:
              attach first (best headless UX), then auto (easy default), then
              manual / edge-tab for advanced hosts. */}
          <div className="space-y-1.5">
            {LAUNCHERS.map(({ value, label, hint }) => (
              <button
                key={value}
                type="button"
                onClick={() => update('trigger', value)}
                title={hint}
                className={`w-full rounded-sm border px-2 py-1.5 text-left text-2xs transition-opacity flex items-center gap-2 ${
                  config.trigger === value
                    ? SELECTED_TONE
                    : SELECTED_TONE_IDLE
                }`}
              >
                <span className={`inline-flex items-center justify-center w-3 h-3 rounded-full border shrink-0 ${config.trigger === value ? 'border-brand bg-brand' : 'border-fg-faint'}`}>
                  {config.trigger === value && <span className="w-1.5 h-1.5 rounded-full bg-brand-fg" />}
                </span>
                <span className="font-medium">{label}</span>
                {value === 'banner' && <span className="ml-auto text-2xs text-ok font-semibold">Recommended</span>}
                {/* The SDK's own default is what is selected until you pick; say so,
                    so "Recommended" elsewhere does not read as a contradiction. */}
                {value === DEFAULT_SDK_CONFIG.trigger && value !== 'banner' && (
                  <span className="ml-auto text-2xs text-fg-secondary font-semibold">Default</span>
                )}
              </button>
            ))}
          </div>
          {config.trigger === 'banner' && (
            <div className="mt-2 rounded-sm border border-edge-subtle bg-surface-raised/50 p-2 space-y-2">
              <p className="text-fg-muted font-medium">Banner options</p>
              {/* Variant */}
              <fieldset>
                <legend className="text-fg-faint mb-1">Style</legend>
                <div className="flex gap-1.5">
                  {(['brand', 'neon', 'subtle'] as BannerVariant[]).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => onChange({ ...config, bannerVariant: v })}
                      className={`px-2 py-0.5 rounded-sm border text-2xs capitalize transition-opacity ${
                        config.bannerVariant === v
                          ? SELECTED_TONE
                          : SELECTED_TONE_IDLE
                      }`}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              </fieldset>
              {/* Position */}
              <fieldset>
                <legend className="text-fg-faint mb-1">Position</legend>
                <div className="flex gap-1.5">
                  {(['top', 'bottom'] as BannerPosition[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => onChange({ ...config, bannerPosition: p })}
                      className={`px-2 py-0.5 rounded-sm border text-2xs capitalize transition-opacity ${
                        config.bannerPosition === p
                          ? SELECTED_TONE
                          : SELECTED_TONE_IDLE
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </fieldset>
              {/* Rich banner copy */}
              <label className="block">
                <span className="text-fg-faint">Banner message</span>
                <input
                  type="text"
                  value={config.bannerMessage}
                  onChange={(e) => onChange({ ...config, bannerMessage: e.target.value })}
                  placeholder="e.g. This app is in beta, so expect rough edges."
                  className="mt-0.5 w-full px-2 py-1 bg-surface-overlay border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand text-2xs"
                />
              </label>
              <label className="block">
                <span className="text-fg-faint">Pill label</span>
                <input
                  type="text"
                  value={config.bannerLabel}
                  onChange={(e) => onChange({ ...config, bannerLabel: e.target.value })}
                  placeholder={MUSHI_COPY.bannerLabel}
                  title="Avoid “Beta” in a store build: Apple can reject the app under guideline 2.2 (beta testing belongs in TestFlight)."
                  className="mt-0.5 w-full px-2 py-1 bg-surface-overlay border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand text-2xs"
                />
              </label>
              {/* Bug CTA label */}
              <label className="block">
                <span className="text-fg-faint">Bug button label</span>
                <input
                  type="text"
                  value={config.bannerBugCta}
                  onChange={(e) => onChange({ ...config, bannerBugCta: e.target.value })}
                  placeholder="🐛 Report a bug"
                  className="mt-0.5 w-full px-2 py-1 bg-surface-overlay border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand text-2xs"
                />
              </label>
              {/* Feature CTA toggle */}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={config.bannerFeatureCta}
                  onChange={(e) => onChange({ ...config, bannerFeatureCta: e.target.checked })}
                  className="h-3 w-3 accent-brand"
                />
                <span className="text-fg-muted">Show "Request feature" button</span>
              </label>
            </div>
          )}
          {config.trigger === 'attach' && (
            <label className="block mt-2">
              <span className="text-fg-muted">CSS selector (optional)</span>
              <input
                type="text"
                value={config.attachToSelector}
                onChange={(e) => update('attachToSelector', e.target.value)}
                placeholder="e.g. #report-button"
                className="mt-1 w-full px-2 py-1 bg-surface-raised border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand font-mono text-2xs"
              />
              <p className="text-fg-faint text-xs mt-0.5">Leave blank to set programmatically via <code>sdk.attachTo(el)</code>.</p>
            </label>
          )}
          <p className="mt-1 text-fg-faint inline-flex items-center gap-1">
            Smart hide uses this mode as the desktop baseline.
            <ConfigHelp helpId="sdk-install.smart_hide" />
          </p>
        </fieldset>
      )}

      {/* Theme + trigger text on one row */}
      <div className="grid grid-cols-2 gap-3">
        <fieldset>
          <legend className="text-2xs text-fg-secondary font-semibold mb-1 inline-flex items-center gap-1">
            Theme
            <ConfigHelp helpId="sdk-install.theme" />
          </legend>
          <div className="flex gap-1" role="radiogroup" aria-label="Widget theme">
            {THEMES.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={config.theme === t}
                title={THEME_TITLE[t]}
                onClick={() => update('theme', t)}
                className={`px-2 py-1 rounded-sm capitalize transition-opacity ${
                  config.theme === t
                    ? 'bg-brand text-brand-fg'
                    : 'bg-surface-raised text-fg-muted border border-edge-subtle hover:text-fg'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="block">
          <span className="text-2xs text-fg-secondary font-semibold inline-flex items-center gap-1">
            Trigger
            <ConfigHelp helpId="sdk-install.trigger_text" />
          </span>
          <input
            type="text"
            value={config.triggerText}
            onChange={(e) => update('triggerText', e.target.value.slice(0, 12))}
            maxLength={12}
            className="mt-1 w-full px-2 py-1 bg-surface-raised border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
            placeholder="\u{1F41B}"
            aria-label="Trigger button text or emoji"
          />
        </label>
      </div>

      <AccentField value={config.accent} onChange={(next) => update('accent', next)} />
      {/* Web SDKs read these from the console at startup; the snippet leaves
          them out unless the person locks them in code (ADR 0068). Mobile and
          server snippets always carry their options, so no toggle there. */}
      {onLockInCodeChange && !isMobileFramework(framework) && !isServerFramework(framework) && (
        <label className="flex items-start gap-2 -mt-1">
          <input
            type="checkbox"
            checked={lockInCode}
            onChange={(e) => onLockInCodeChange(e.target.checked)}
            className="mt-0.5 h-3 w-3 accent-brand"
            data-testid="lock-in-code"
          />
          <span>
            <span className="block text-fg-secondary font-medium">Lock these settings in my code</span>
            <span className="block text-fg-faint mt-0.5" data-testid="code-wins-note">
              {lockInCode
                ? `The snippet now includes position, theme, trigger, colour and capture. ${CODE_WINS}`
                : 'Off: the snippet leaves these out and your app takes them from here at startup, so you can change them without a redeploy.'}
            </span>
          </span>
        </label>
      )}
      {(!onLockInCodeChange || isMobileFramework(framework) || isServerFramework(framework)) && (
        <p className="text-xs text-fg-faint -mt-1" data-testid="code-wins-note">
          Position, theme, trigger and colour: {CODE_WINS}
        </p>
      )}

      {/* Capture options */}
      <fieldset>
        <legend className="text-2xs text-fg-secondary font-semibold mb-1">Capture</legend>
        <div className="grid grid-cols-2 gap-1.5">
          <CaptureToggle
            label="Console logs"
            helpId="sdk-install.capture_console"
            checked={config.capture.console}
            onChange={(v) => updateCapture('console', v)}
          />
          <CaptureToggle
            label="Network calls"
            helpId="sdk-install.capture_network"
            checked={config.capture.network}
            onChange={(v) => updateCapture('network', v)}
          />
          <CaptureToggle
            label="Performance"
            helpId="sdk-install.capture_performance"
            checked={config.capture.performance}
            onChange={(v) => updateCapture('performance', v)}
          />
          <CaptureToggle
            label="Element picker"
            helpId="sdk-install.capture_element_picker"
            checked={config.capture.elementSelector}
            onChange={(v) => updateCapture('elementSelector', v)}
          />
        </div>
        <label className="block mt-2">
          <span className="text-fg-muted inline-flex items-center gap-1">
            Screenshot
            <ConfigHelp helpId="sdk-install.screenshot_mode" />
          </span>
          <select
            value={config.capture.screenshot}
            onChange={(e) => updateCapture('screenshot', e.target.value as ScreenshotMode)}
            className="ml-2 px-2 py-0.5 bg-surface-raised border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
          >
            {SCREENSHOT_MODES.map((m) => (
              <option key={m} value={m}>{SCREENSHOT_LABEL[m]}</option>
            ))}
          </select>
        </label>
        {config.capture.screenshot !== 'off' && (
          <div className="mt-2 pl-4">
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.screenshotSensitiveHint !== false}
                onChange={(e) =>
                  update(
                    'screenshotSensitiveHint',
                    e.target.checked
                      ? typeof config.screenshotSensitiveHint === 'string'
                        ? config.screenshotSensitiveHint
                        : true
                      : false,
                  )
                }
                className="accent-brand"
              />
              <span className="text-fg-muted inline-flex items-center gap-1">
                Privacy caption on screenshot preview
                <ConfigHelp helpId="sdk-install.screenshot_sensitive_hint" />
              </span>
            </label>
            {config.screenshotSensitiveHint !== false && (
              <input
                type="text"
                maxLength={200}
                value={typeof config.screenshotSensitiveHint === 'string' ? config.screenshotSensitiveHint : ''}
                placeholder="Default: warn not to share passwords or personal info"
                onChange={(e) => update('screenshotSensitiveHint', e.target.value ? e.target.value : true)}
                className="mt-1.5 w-full px-2 py-1 bg-surface-raised border border-edge-subtle rounded-sm text-fg placeholder:text-fg-faint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
              />
            )}
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend className="text-2xs text-fg-secondary font-semibold mb-1">
          Native mobile
        </legend>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="text-fg-muted">Trigger</span>
            <select
              value={config.native.triggerMode}
              onChange={(e) => updateNative('triggerMode', e.target.value as SdkPreviewConfig['native']['triggerMode'])}
              className="mt-1 w-full px-2 py-1 bg-surface-raised border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
            >
              {NATIVE_TRIGGER_MODES.map((mode) => (
                <option key={mode} value={mode}>{mode}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-fg-muted">Min description (characters)</span>
            <input
              type="number"
              min={0}
              max={1000}
              value={config.native.minDescriptionLength}
              onChange={(e) => updateNative('minDescriptionLength', Number(e.target.value))}
              className="mt-1 w-full px-2 py-1 bg-surface-raised border border-edge-subtle rounded-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
            />
          </label>
        </div>
      </fieldset>
    </div>
  )
}

function CaptureToggle({
  label,
  checked,
  onChange,
  helpId,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  /** Optional id into `apps/admin/src/lib/configDocs.ts`. */
  helpId?: string
}) {
  return (
    <label className="flex items-center gap-1.5 cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3 w-3 accent-brand"
      />
      <span className="text-fg-secondary inline-flex items-center gap-1">
        {label}
        {helpId && <ConfigHelp helpId={helpId} />}
      </span>
    </label>
  )
}
