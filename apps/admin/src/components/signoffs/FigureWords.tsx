/**
 * FILE: apps/admin/src/components/signoffs/FigureWords.tsx
 * PURPOSE: A counted sentence whose number is the thing to see: "19 not read since shipping" with the 19 as a
 *          figure (ADR 0171 §4). The words stay the registry's own (lib/facts.ts), so nothing is said anew.
 */

export function FigureWords({ text }: { text: string }) {
  const at = /^\d[\d,]*/.exec(text)
  if (!at) return <>{text}</>
  return <><span className="ground-figure">{at[0]}</span><span className="font-semibold">{text.slice(at[0].length)}</span></>
}
