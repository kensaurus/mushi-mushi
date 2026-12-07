/**
 * The console-only events (packages/core/src/console-events.ts) are kept out of the SDK entry, but
 * the edge functions' generated taxonomy mirror must still list them so the ingest route accepts
 * them like any taxonomy event, required keys included.
 */
import { describe, expect, it } from 'vitest'
import { MUSHI_EVENTS } from '../../supabase/functions/_shared/analytics-taxonomy.generated.ts'
import { CONSOLE_EVENTS } from '../../../core/src/console-events'
import { MUSHI_EVENTS as SDK_EVENTS } from '../../../core/src/analytics-taxonomy'

describe('console-only events in the server mirror', () => {
  it('lists every console-only event with its surface and required keys', () => {
    for (const [name, spec] of Object.entries(CONSOLE_EVENTS)) {
      const mirrored = (MUSHI_EVENTS as Record<string, { surface: unknown; required: readonly string[] }>)[name]
      expect(mirrored, name).toBeDefined()
      expect(mirrored.surface).toEqual(spec.surface)
      expect([...mirrored.required]).toEqual([...spec.required])
    }
  })

  it('accepts starting_point_chosen with goal, from and suggested; the SDK entry does not carry it', () => {
    expect(MUSHI_EVENTS.starting_point_chosen.required).toEqual(['goal', 'from', 'suggested'])
    expect(Object.prototype.hasOwnProperty.call(SDK_EVENTS, 'starting_point_chosen')).toBe(false)
  })

  it('a console-only name never shadows an SDK event', () => {
    for (const name of Object.keys(CONSOLE_EVENTS)) {
      expect(Object.prototype.hasOwnProperty.call(SDK_EVENTS, name), name).toBe(false)
    }
  })
})
