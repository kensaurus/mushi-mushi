/**
 * FILE: apps/admin/src/components/report-detail/categoryTone.ts
 * PURPOSE: Neutral chips for the bug page. The bug page draws a report's category (Bug, Slow, Visual…) as a
 *          neutral chip. The shared category map once painted "bug" red, and the
 *          bug page showed that red "Bug" in four places although nothing
 *          had failed (R2 sweep 2026-11-18). Red stays for failures.
 */

import { CHIP_TONE } from '../../lib/chipTone'

export const CATEGORY_NEUTRAL = CHIP_TONE.neutral
