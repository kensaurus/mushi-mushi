import { describe, expect, it } from 'vitest'
import { buildSdkDiagnostic } from './SetupChecklist'
import type { SetupStep } from '../lib/useSetupStatus'

// UW-KEY: an app still sending a revoked key read "API key has never been used" (add the report
// button), though the button was live and its reports were being refused.
function step(diagnostic: SetupStep['diagnostic']): SetupStep {
  return { id: 'sdk_installed', label: 'SDK', description: '', complete: false, required: true, cta_to: '/onboarding', cta_label: 'Set up', diagnostic }
}

describe('setup checklist: SDK step diagnostic', () => {
  it('says a revoked key is still in use, not that the key was never used', () => {
    const out = buildSdkDiagnostic(
      step({ last_sdk_seen_at: null, last_sdk_origin: null, last_sdk_user_agent: null, last_sdk_endpoint_host: null, revoked_key_seen_at: new Date(Date.now() - 3 * 60_000).toISOString() }),
      null,
    )
    expect(out?.tone).toBe('warn')
    expect(out?.lines.join(' ')).toMatch(/^A revoked key is still in use \(last seen /)
    expect(out?.lines.join(' ')).not.toMatch(/never been used/)
  })

  it('keeps the "never been used" line when no revoked key was seen', () => {
    const out = buildSdkDiagnostic(step({ last_sdk_seen_at: null, last_sdk_origin: null, last_sdk_user_agent: null, last_sdk_endpoint_host: null }), null)
    expect(out?.lines.join(' ')).toMatch(/never been used/)
  })
})
