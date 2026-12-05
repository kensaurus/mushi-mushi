/**
 * FILE: sdk-config-widget-switch.test.ts
 * PURPOSE: ADR 0122. The widget switch reaches the SDK as `paused` in
 *          GET /v1/sdk/config: for every version, or only for the listed ones.
 *          It is left out when off or unread, so a Mushi outage never hides a
 *          customer's widget. The reason a person wrote never travels.
 */

import { describe, expect, it } from 'vitest'
import { normalizeSdkConfig, parseWidgetSwitch, widgetPauseFrom } from '../../supabase/functions/_shared/sdk-config.ts'

const PID = '11111111-1111-4111-8111-111111111111'

describe('widgetPauseFrom', () => {
  it('is null when no row pauses the widget, or there are no rows', () => {
    expect(widgetPauseFrom(null)).toBeNull()
    expect(widgetPauseFrom([])).toBeNull()
    expect(widgetPauseFrom([{ project_id: null, widget_paused: false }, { project_id: PID, widget_paused: false, widget_paused_versions: ['1.2.3'] }])).toBeNull()
  })

  it('pauses every version when a paused row lists none, whichever row it is', () => {
    expect(widgetPauseFrom([{ project_id: null, widget_paused: true, widget_paused_versions: null }])).toEqual({ versions: null })
    expect(
      widgetPauseFrom([
        { project_id: null, widget_paused: true, widget_paused_versions: ['1.42.0'] },
        { project_id: PID, widget_paused: true, widget_paused_versions: [] },
      ]),
    ).toEqual({ versions: null })
  })

  it('adds up the versions of the platform and the app rows', () => {
    expect(
      widgetPauseFrom([
        { project_id: null, widget_paused: true, widget_paused_versions: ['1.42.0'] },
        { project_id: PID, widget_paused: true, widget_paused_versions: ['1.42.0', '1.43.0-next.1'] },
      ]),
    ).toEqual({ versions: ['1.42.0', '1.43.0-next.1'] })
  })
})

describe('GET /v1/sdk/config `paused`', () => {
  it('is absent when the switch is off or could not be read', () => {
    expect(normalizeSdkConfig(null)).not.toHaveProperty('paused')
    expect(normalizeSdkConfig(null, { widgetPause: null })).not.toHaveProperty('paused')
  })

  it('carries only the versions', () => {
    const cfg = normalizeSdkConfig(null, { widgetPause: { versions: ['1.42.0'] } }) as Record<string, unknown>
    expect(cfg.paused).toEqual({ versions: ['1.42.0'] })
    expect(JSON.stringify(cfg.paused)).not.toMatch(/reason/)
  })
})

describe('parseWidgetSwitch', () => {
  it('needs paused as a boolean and a reason of at least 5 characters', () => {
    expect(parseWidgetSwitch({ reason: 'bad release' })).toMatchObject({ ok: false })
    expect(parseWidgetSwitch({ paused: true, reason: 'no' })).toMatchObject({ ok: false })
  })

  it('takes listed versions, and none means every version', () => {
    expect(parseWidgetSwitch({ paused: true, reason: 'bad release', versions: ['1.42.0', ' 1.42.1 '] })).toEqual({
      ok: true,
      value: { paused: true, versions: ['1.42.0', '1.42.1'], reason: 'bad release' },
    })
    expect(parseWidgetSwitch({ paused: true, reason: 'bad release' })).toMatchObject({ ok: true, value: { versions: null } })
  })

  it('refuses a version that is not x.y.z, and more than 20', () => {
    expect(parseWidgetSwitch({ paused: true, reason: 'bad release', versions: ['latest'] })).toMatchObject({ ok: false })
    expect(parseWidgetSwitch({ paused: true, reason: 'bad release', versions: Array.from({ length: 21 }, (_, i) => `1.0.${i}`) })).toMatchObject({ ok: false })
  })

  it('drops the versions when turning the widget back on', () => {
    expect(parseWidgetSwitch({ paused: false, reason: 'fixed in 1.42.1', versions: ['1.42.0'] })).toEqual({
      ok: true,
      value: { paused: false, versions: null, reason: 'fixed in 1.42.1' },
    })
  })
})
