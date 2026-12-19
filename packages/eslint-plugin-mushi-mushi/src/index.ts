// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * eslint-plugin-mushi-mushi
 *
 * `recommended` ships the two rules implementing whitepaper Gates 1 and 2,
 * plus the check that keeps their allowlist marker out of rendered text.
 * The design-system rules live in the monorepo's own `internal` preset.
 *   - `no-dead-handler` — flags empty / placeholder handlers attached
 *      to UI elements. The single biggest agentic-coding failure mode.
 *   - `no-mock-leak`   — flags faker / msw imports + obvious placeholder
 *      arrays in production-path source files.
 *
 * Both ship under MIT so customers can drop them into existing flat or
 * legacy ESLint configs without paying for Mushi Mushi (whitepaper §8.4).
 *
 * Private since ADR 0060 Phase 1b: users get these rules from the
 * `mushi-mushi/eslint` subpath, which bundles this package. Inside the
 * monorepo it is still imported by name through `workspace:`.
 *
 * Usage (flat config):
 *
 *   import mushi from 'mushi-mushi/eslint'
 *   export default [
 *     mushi.configs.recommended,
 *   ]
 *
 * Usage (legacy):
 *
 *   {
 *     "plugins": ["mushi-mushi"],
 *     "extends": ["plugin:mushi-mushi/legacy"]
 *   }
 */

import type { ESLint, Linter, Rule } from 'eslint'

import noDeadHandler from './rules/no-dead-handler.js'
import noMockLeak from './rules/no-mock-leak.js'
import noRawPaletteColor from './rules/no-raw-palette-color.js'
import noText3xsOnInteractive from './rules/no-text-3xs-on-interactive.js'
import noHandRolledDialog from './rules/no-hand-rolled-dialog.js'
import noHandRolledTablist from './rules/no-hand-rolled-tablist.js'
import noMissingPagePosture from './rules/no-missing-page-posture.js'
import noLegacyShadcnTokens from './rules/no-legacy-shadcn-tokens.js'
import noAccentForSelection from './rules/no-accent-for-selection.js'
import noRawHexInWidget from './rules/no-raw-hex-in-widget.js'
import noCardElevatedOutsideAllowlist from './rules/no-card-elevated-outside-allowlist.js'
import noRawSemanticOnMuted from './rules/no-raw-semantic-on-muted.js'
import noRawCssVarText from './rules/no-raw-css-var-text.js'
import noRedundantBorderOnChipTone from './rules/no-redundant-border-on-chip-tone.js'
import noLegacyPageHeaderInPages from './rules/no-legacy-page-header-in-pages.js'
import noPageRootPadding from './rules/no-page-root-padding.js'
import noArbitraryLengthValue from './rules/no-arbitrary-length-value.js'
import preferCardPrimitive from './rules/prefer-card-primitive.js'
import noAllowlistJsxTextnode from './rules/no-allowlist-jsx-textnode.js'
import noAdHocTintedChip from './rules/no-ad-hoc-tinted-chip.js'
import noLayoutBox from './rules/no-layout-box.js'
import noImplicitDateLocale from './rules/no-implicit-date-locale.js'

const PLUGIN_NAME = 'mushi-mushi'

const rules: Record<string, Rule.RuleModule> = {
  'no-dead-handler': noDeadHandler,
  'no-mock-leak': noMockLeak,
  'no-raw-palette-color': noRawPaletteColor,
  'no-text-3xs-on-interactive': noText3xsOnInteractive,
  'no-hand-rolled-dialog': noHandRolledDialog,
  'no-hand-rolled-tablist': noHandRolledTablist,
  'no-missing-page-posture': noMissingPagePosture,
  'no-legacy-shadcn-tokens': noLegacyShadcnTokens,
  'no-accent-for-selection': noAccentForSelection,
  'no-raw-hex-in-widget': noRawHexInWidget,
  'no-card-elevated-outside-allowlist': noCardElevatedOutsideAllowlist,
  'no-raw-semantic-on-muted': noRawSemanticOnMuted,
  'no-raw-css-var-text': noRawCssVarText,
  'no-redundant-border-on-chip-tone': noRedundantBorderOnChipTone,
  'no-legacy-page-header-in-pages': noLegacyPageHeaderInPages,
  'no-page-root-padding': noPageRootPadding,
  'no-arbitrary-length-value': noArbitraryLengthValue,
  'prefer-card-primitive': preferCardPrimitive,
  'no-allowlist-jsx-textnode': noAllowlistJsxTextnode,
  'no-ad-hoc-tinted-chip': noAdHocTintedChip,
  'no-layout-box': noLayoutBox,
  'no-implicit-date-locale': noImplicitDateLocale,
}

/**
 * `recommended` / `legacy`: the agentic-failure rules only, for any app.
 * Gate 1 (empty handlers), Gate 2 (mock data in production paths) and the
 * check that keeps their allowlist marker from rendering as page text.
 * It used to switch on all 19 rules, including the Mushi console's own
 * design-system rules, which fail on any other codebase (Mushi report
 * c3ed8b60).
 */
const recommendedRules: Linter.RulesRecord = {
  [`${PLUGIN_NAME}/no-dead-handler`]: 'error',
  [`${PLUGIN_NAME}/no-mock-leak`]: 'error',
  [`${PLUGIN_NAME}/no-allowlist-jsx-textnode`]: 'error',
}

/**
 * `internal`: the Mushi monorepo's own preset (console, docs, widgets).
 * Adds the design-system rules, which assume Mushi's tokens and
 * components. Not meant for other apps; severities as before the split.
 */
const internalRules: Linter.RulesRecord = {
  [`${PLUGIN_NAME}/no-dead-handler`]: 'error',
  [`${PLUGIN_NAME}/no-mock-leak`]: 'error',
  [`${PLUGIN_NAME}/no-raw-palette-color`]: 'warn',
  [`${PLUGIN_NAME}/no-text-3xs-on-interactive`]: 'warn',
  [`${PLUGIN_NAME}/no-hand-rolled-dialog`]: 'error',
  [`${PLUGIN_NAME}/no-hand-rolled-tablist`]: 'warn',
  [`${PLUGIN_NAME}/no-missing-page-posture`]: 'warn',
  [`${PLUGIN_NAME}/no-legacy-shadcn-tokens`]: 'warn',
  [`${PLUGIN_NAME}/no-accent-for-selection`]: 'warn',
  [`${PLUGIN_NAME}/no-raw-hex-in-widget`]: 'error',
  [`${PLUGIN_NAME}/no-card-elevated-outside-allowlist`]: 'warn',
  [`${PLUGIN_NAME}/no-raw-semantic-on-muted`]: 'warn',
  [`${PLUGIN_NAME}/no-raw-css-var-text`]: 'warn',
  [`${PLUGIN_NAME}/no-redundant-border-on-chip-tone`]: 'warn',
  // Admin scaffold anti-drift — start warn; ratchet after Start-here cluster is clean.
  [`${PLUGIN_NAME}/no-legacy-page-header-in-pages`]: 'error',
  [`${PLUGIN_NAME}/no-page-root-padding`]: 'error',
  [`${PLUGIN_NAME}/no-arbitrary-length-value`]: 'error',
  [`${PLUGIN_NAME}/prefer-card-primitive`]: 'error',
  [`${PLUGIN_NAME}/no-allowlist-jsx-textnode`]: 'error',
  // A label is a Badge / SeverityPill / StatusPill / CountBadge, never a tinted span (ADR 0077).
  [`${PLUGIN_NAME}/no-ad-hoc-tinted-chip`]: 'error',
  // The console is flat and ruled (ADR 0099); the console's config passes its per-file baseline.
  [`${PLUGIN_NAME}/no-layout-box`]: 'warn',
  // Off here: the SDK widgets follow their host's locale on purpose. The console (English copy)
  // turns it on in its own config (console review 2026-12-18, U5).
  [`${PLUGIN_NAME}/no-implicit-date-locale`]: 'off',
}

/**
 * Default export — works as both a flat-config plugin and a legacy plugin.
 * The shape (`rules` + `configs`) is what ESLint expects from a flat-config
 * plugin object, and the `meta` block makes it self-identify in errors.
 *
 * `configs` is intentionally typed as `Record<string, unknown>` so we can
 * register both flat (`{plugins: {…}, rules: …}`) and legacy
 * (`{plugins: [...], rules: …}`) shapes side-by-side. ESLint validates
 * the chosen shape at the consumer's call site.
 */
interface MushiPlugin {
  meta: { name: string; version: string }
  rules: Record<string, Rule.RuleModule>
  configs: Record<string, unknown>
}

const plugin: MushiPlugin = {
  meta: { name: 'eslint-plugin-mushi-mushi', version: '0.1.0' },
  rules,
  configs: {},
}

plugin.configs.recommended = {
  plugins: { [PLUGIN_NAME]: plugin as unknown as ESLint.Plugin },
  rules: recommendedRules,
}
plugin.configs.legacy = {
  plugins: [PLUGIN_NAME],
  rules: recommendedRules,
}
plugin.configs.internal = {
  plugins: { [PLUGIN_NAME]: plugin as unknown as ESLint.Plugin },
  rules: internalRules,
}

export default plugin
