/**
 * FILE: apps/admin/src/components/ground/places/SkillsGround.tsx
 * PURPOSE: The picture over Agent skills › Sources: a garden with one plant per skill, a bed per kind, the largest
 *          first and as wide as it is large. What the last sync added or changed is in flower.
 */

import type { AgentSkill, SkillSource } from '../../skills/skillPipelineTypes'
import { Plant } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

/** The server stamps a skill only when a sync changed it, and the source when the sync ends. */
const ONE_SYNC = 15 * 60_000
const ROW = 21
const STEP = 17
const NARROW = 76
/** The dark soil under the beds. */
const DEEP = 14

/** @internal Exported for tests. The beds that fit in `width`; the smallest share the last one. */
export function skillBeds<T extends { category: string }>(skills: readonly T[], width: number): Array<{ kind: string; skills: T[] }> {
  const by = new Map<string, T[]>()
  for (const s of skills) by.set(s.category, [...(by.get(s.category) ?? []), s])
  const beds = [...by].map(([kind, list]) => ({ kind, skills: list })).sort((a, b) => b.skills.length - a.skills.length)
  const fit = Math.max(2, Math.floor(width / 84))
  if (beds.length <= fit) return beds
  return [...beds.slice(0, fit - 1), { kind: 'other', skills: beds.slice(fit - 1).flatMap((b) => b.skills) }]
}

type Synced = Partial<Pick<SkillSource, 'id' | 'last_synced_at' | 'last_sync_stats'>>

/**
 * @internal Exported for tests. Skills the last sync of their own repo changed. A sync that wrote none changed none,
 * however soon it followed one that did; one that wrote every file again (a first or a full sync) does not say which.
 */
export function changedAtSync<T extends { updated_at: string; source_id?: string }>(skills: readonly T[], sources: readonly Synced[]): T[] {
  return sources.flatMap((s) => {
    const { synced = 0, unchanged = 0 } = s.last_sync_stats ?? {}
    if (!s.id || !s.last_synced_at || synced === 0 || unchanged === 0) return []
    const end = Date.parse(s.last_synced_at)
    return skills
      .filter((k) => k.source_id === s.id && Math.abs(end - Date.parse(k.updated_at)) < ONE_SYNC)
      // An earlier sync a few minutes before wrote skills too: this one wrote the newest.
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, synced)
  })
}

/** @internal Exported for tests. The beds side by side, and plants small enough that every one of them has its place. */
export function layBeds<T extends { category: string }>(skills: readonly T[], w: number, h: number) {
  const side = w < 640 ? 16 : 24
  const beds = skillBeds(skills, w - 2 * side)
  const spare = Math.max(0, w - 2 * side - beds.length * NARROW)
  let x = side
  const laid = beds.map((b) => {
    const whole = NARROW + (spare * b.skills.length) / skills.length
    const bed = { ...b, x, whole }
    x += whole
    return bed
  })
  for (let size = 1; ; size -= 0.05) {
    const cols = laid.map((b) => Math.max(1, Math.floor((b.whole - 12) / (STEP * size))))
    const most = Math.max(...laid.map((b, i) => Math.ceil(b.skills.length / cols[i]!)))
    /** From the bottom of the picture up to the grass. */
    const up = Math.min(h - 104, 26 + most * ROW * size)
    if (2 + (most - 1) * ROW * size <= up - DEEP || size <= 0.4) return { beds: laid.map((b, i) => ({ ...b, cols: cols[i]! })), size, up }
  }
}

export function SkillsGround({ skills, total, changed: fresh }: { skills: readonly AgentSkill[]; /** In the whole catalog; the page reads the first 200. */ total: number; changed: readonly AgentSkill[] }) {
  const changed = new Set(fresh.map((s) => s.id))
  const all = Math.max(total, skills.length)
  return (
    <PlaceGround
      id="skills"
      label="Every skill, by kind"
      ready
      testId="skills-ground"
      title={`${all.toLocaleString('en-US')} ${all === 1 ? 'skill' : 'skills'} your agent can use`}
      facts={all > skills.length ? `Drawn: the first ${skills.length}.` : changed.size > 0 ? changed.size === 1 ? 'The one in flower changed at the last sync.' : `The ${changed.size} in flower changed at the last sync.` : null}
      scene={({ w, h, ground }) => {
        const { beds, size, up } = layBeds(skills, w, h)
        const points: GroundScene['points'] = [[0, h - up - 3], [w * 0.4, h - up], [w * 0.8, h - up - 5], [w, h - up - 2]]
        const y = ground(points)
        let i = 0
        return {
          points,
          marks: beds.map((b) => [...b.skills].sort((p, q) => Number(changed.has(q.id)) - Number(changed.has(p.id))).map((s, n) => {
            const x = b.x + 8 + (n % b.cols) * STEP * size
            return <g key={s.id}><title>{s.title}</title><Plant x={x} y={y(x) + 2 + Math.floor(n / b.cols) * ROW * size} size={size} fresh={changed.has(s.id)} i={i++ % 24} /></g>
          })),
        }
      }}
      numbers={(w) => {
        const { beds } = layBeds(skills, w, 0)
        return (
          <ul className="ground-numbers" style={{ gridTemplateColumns: beds.map((b) => `${b.whole}px`).join(' ') }}>
            {beds.map((b) => (
              <li key={b.kind} className="min-w-0">
                <span className="ground-count"><span className="ground-n tabular-nums">{b.skills.length}</span></span>
                <span className="ground-under block truncate first-letter:uppercase">{b.kind}</span>
              </li>
            ))}
          </ul>
        )
      }}
    />
  )
}
