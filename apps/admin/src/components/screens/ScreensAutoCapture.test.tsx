import { describe, expect, it } from 'vitest'
import { automationLine } from './ScreensAutoCapture'

describe('Set up automatic captures', () => {
  it('says in one line where setup stands, and that dropping screenshots still works', () => {
    expect(automationLine({ repo: null, connected: false, installed: null })).toMatch(/Link your app's GitHub repo/)
    expect(automationLine({ repo: 'acme/shop', connected: false, installed: null })).toMatch(/Connect GitHub for acme\/shop.*drop screenshots/)
    expect(automationLine({ repo: 'acme/shop', connected: true, installed: false })).toMatch(/adds a small workflow to acme\/shop/)
    expect(automationLine({ repo: 'acme/shop', connected: true, installed: true })).toMatch(/version and build/)
  })
})
