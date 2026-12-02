/**
 * FILE: apps/admin/src/lib/insideCard.ts
 * PURPOSE: Whether a component renders inside a `Card` (ADR 0081, 2026-12-02:
 *          "no card-in-card"). `Card` provides it; `ContainedBlock` reads it
 *          and draws no box of its own inside a card. Kept in lib so the
 *          primitives can share it without importing each other.
 */
import { createContext, useContext } from 'react'

export const InsideCardContext = createContext(false)

export function useInsideCard(): boolean {
  return useContext(InsideCardContext)
}
