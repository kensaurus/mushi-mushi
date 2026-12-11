/**
 * FILE: check-address.test.ts
 * PURPOSE: The one address Mushi Mushi's checks run against (r8 walk #22): Settings' saved web
 *          address, else the monitor's. The acceptance check read `crawler ?? monitor`, so an empty
 *          saved field ('') refused the check while the bug page said an address was set.
 */
import { describe, expect, it } from 'vitest'
import { checkAddress } from '../../supabase/functions/_shared/check-address.ts'

describe('checkAddress', () => {
  it('the saved address first, then the monitor; blank counts as none', () => {
    expect(checkAddress({ crawler_base_url: 'https://mushi.kensaur.us/', synthetic_monitor_target_url: 'https://m.example' })).toBe('https://mushi.kensaur.us/')
    expect(checkAddress({ crawler_base_url: '', synthetic_monitor_target_url: ' https://m.example ' })).toBe('https://m.example')
    expect(checkAddress({ crawler_base_url: null, synthetic_monitor_target_url: '   ' })).toBeNull()
    expect(checkAddress(null)).toBeNull()
  })
})
