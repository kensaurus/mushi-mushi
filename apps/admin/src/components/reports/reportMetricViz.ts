/**
 * Pure helpers for the blast radius blocks in the triage table.
 */

export type BlastIntensity = 'idle' | 'low' | 'medium' | 'high' | 'critical'

export function blastRadiusIntensity(value: number): BlastIntensity {
  if (value <= 1) return 'idle'
  if (value >= 10) return 'critical'
  if (value >= 5) return 'high'
  if (value >= 3) return 'medium'
  return 'low'
}

export function blastRadiusBlockTone(intensity: BlastIntensity, filled: boolean): string {
  if (!filled) return 'bg-edge-subtle/70'
  switch (intensity) {
    case 'critical':
      return 'bg-danger'
    case 'high':
      return 'bg-warn'
    case 'medium':
      return 'bg-brand/80'
    case 'low':
      return 'bg-info/70'
    default:
      return 'bg-edge-subtle/70'
  }
}

export function blastRadiusFilledBlocks(value: number, maxBlocks = 5): number {
  if (value <= 1) return 0
  return Math.min(maxBlocks, Math.max(1, Math.ceil(value / 2)))
}
