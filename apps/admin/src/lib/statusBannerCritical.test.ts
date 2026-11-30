import { describe, expect, it } from 'vitest'
import { isComplianceStatusBannerCritical } from '../components/compliance/ComplianceStatusBanner'

describe('isComplianceStatusBannerCritical', () => {
  it('returns false when compliant and entitled', () => {
    expect(
      isComplianceStatusBannerCritical({
        projectId: 'p1',
        soc2Entitlement: true,
        controlsFail: 0,
        overdueDsars: 0,
        evidenceNeverGenerated: false,
        controlsWarn: 0,
        atRiskDsars: 0,
      } as Parameters<typeof isComplianceStatusBannerCritical>[0]),
    ).toBe(false)
  })
})
