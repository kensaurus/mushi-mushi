import type {
  BannerPosition,
  BannerVariant,
  SdkPreviewConfig,
  WidgetPosition,
  WidgetTheme,
  WidgetTrigger,
} from '../../lib/sdkSnippets'

/** Subset of assistant config used by the live widget preview mock. */
export interface AssistantPreviewState {
  enabled: boolean
  label: string
  greeting: string
}

export interface RemoteSdkConfig {
  enabled?: boolean
  /** False for members: they can read the settings, only owners and admins save. */
  canEdit?: boolean
  widget?: {
    position?: WidgetPosition
    theme?: WidgetTheme
    trigger?: WidgetTrigger
    triggerText?: string | null
    /** `#rrggbb`, or absent/null for auto (match the site). PUT accepts null to clear. */
    accent?: string | null
    /** Black or white, chosen by the server for the accent (read only). */
    accentText?: string
    attachToSelector?: string | null
    launcher?: WidgetTrigger
    bannerVariant?: BannerVariant
    bannerPosition?: BannerPosition
    bannerBugCta?: string | null
    bannerFeatureCta?: boolean
    bannerMessage?: string | null
    bannerLabel?: string | null
    screenshotSensitiveHint?: boolean | string | null
  }
  capture?: SdkPreviewConfig['capture']
  native?: SdkPreviewConfig['native']
}

export interface SdkInstallCardProps {
  /** The project's external `project_id` (the value the SDK sends back to the
   *  ingest endpoint) — not the internal UUID. */
  projectId: string
  /** Project slug — drives Expo env-var snippets and default framework tab. */
  projectSlug?: string | null
  /** Optional linked-repo package.json text for frameworkDetect auto-tab. */
  linkedPackageJson?: string | null
  /** Plaintext API key, only available the moment after a mint. */
  apiKey?: string | null
  /** Active key prefixes (e.g. `mushi_a1b2c3d4`) when the full secret is not in memory. */
  keyPrefixes?: string[]
  /** When true, drops outer padding and the descriptive subhead so the card
   *  reads as a sub-block inside another card rather than a full section. */
  compact?: boolean
  /** Render without the card's own border/background, for call sites that
   *  already sit inside a Card. `compact` tunes density, `embedded` removes
   *  chrome — a caller nested one level deep needs both, but they are separate
   *  decisions, so keep them separate props. */
  embedded?: boolean
  /** Show live connection / ingest status chip above the snippet. */
  showConnectionStatus?: boolean
  /**
   * Set up: hold the code back until a key is in hand, so the page never leads
   * with a YOUR_SDK_KEY placeholder; the key panel's one press makes the key and
   * shows the filled code in place (owner's walk, 2026-12-01). "I have my key"
   * still opens it.
   */
  codeAfterKey?: boolean
  /**
   * AgentSetupOffer stands above this card. Its button is the main one, so making a key is the second, and the
   * request for an agent that is already connected is left out: an agent without the tools could not follow it.
   */
  agentOfferAbove?: boolean
  /** Called after the key panel makes a key (Set up reloads its steps). */
  onKeyMade?: () => void
}
