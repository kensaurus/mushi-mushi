/**
 * The row inside a guide. The guide itself is a panel on the page and plain inside a card
 * (FeatureExplainPanel, ADR 0147). Never use bg-transparent or an alpha-mixed surface token here;
 * they let the page grey through.
 */

/** Neutral inset row inside a guide. */
export const GUIDE_STAGE_ROW_NEUTRAL = 'border-edge-subtle bg-surface-overlay'
