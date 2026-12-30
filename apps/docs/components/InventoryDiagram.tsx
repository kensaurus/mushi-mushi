'use client'

import { VIZ } from '../lib/viz-tokens'
import {
  DiagramFigure,
  DiagramHArrow,
  DiagramNode,
  DiagramVArrow,
} from './diagram-primitives'

// The gates `mushi-mcp-ci gates` runs for `all` (packages/mcp-ci/src/gates.ts ALL_GATES).
const GATES = [
  { num: '1', title: 'dead_handler', desc: 'A button or form that does nothing', tag: 'ESLint in your CI', color: VIZ.info },
  { num: '2', title: 'mock_leak', desc: 'Made-up data in code your users run', tag: 'ESLint in your CI', color: VIZ.info },
  { num: '3', title: 'api_contract', desc: 'The app calls an address that no backend route answers', tag: 'Mushi Mushi server', color: VIZ.warn },
  { num: '4', title: 'status_claim', desc: 'The inventory says verified, and nothing proves it', tag: 'Mushi Mushi server', color: VIZ.warn },
  { num: '5', title: 'orphan_endpoint', desc: 'A backend route nobody called in 30 days (a warning)', tag: 'Mushi Mushi server', color: VIZ.accent },
  { num: '6', title: 'unknown_call', desc: 'Your users\' browsers call an address the inventory does not know', tag: 'Mushi Mushi server', color: VIZ.accent },
]

const INVENTORY_MODEL_ARIA =
  'Inventory model: project to story to page to element to action, with expected_outcome asserted below the action node.'

/** Visual model diagram: project → story → page → element → action → expected_outcome */
export function InventoryModelDiagram() {
  return (
    <DiagramFigure ariaLabel={INVENTORY_MODEL_ARIA}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 0, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 4 }}>
        <DiagramNode label="project" style={{ flex: '0 0 auto', minWidth: 72 }} />
        <DiagramHArrow />
        <DiagramNode label="story" sub="user-facing goal" style={{ flex: '0 0 auto' }} />
        <DiagramHArrow />
        <DiagramNode label="page" sub="/route" style={{ flex: '0 0 auto' }} />
        <DiagramHArrow />
        <DiagramNode label="element" sub="data-testid" style={{ flex: '0 0 auto' }} />
        <DiagramHArrow />
        <DiagramNode label="action" sub="click / type / submit" accent style={{ flex: '0 0 auto' }} />
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', paddingRight: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <DiagramVArrow label="asserts" />
          <DiagramNode label="expected_outcome" sub="status · JSONPath · DB · UI text" accent style={{ flex: '0 0 auto' }} />
        </div>
      </div>

      <p style={{ margin: '12px 0 0', fontSize: 12, opacity: 0.85, textAlign: 'center', fontFamily: 'var(--mushi-font-mono, monospace)' }}>
        Every <strong>action</strong> carries an <strong>expected_outcome</strong> contract — the source of truth for gates, agents, and the synthetic monitor.
      </p>
    </DiagramFigure>
  )
}

const GATES_ARIA = 'Six inventory gates: dead_handler, mock_leak, api_contract, status_claim, orphan_endpoint, unknown_call.'

/** The six gates of the GitHub Action, in the order it runs them. */
export function GatesStrip() {
  return (
    <div className="not-prose my-6" role="img" aria-label={GATES_ARIA}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
        {GATES.map((g) => (
          <div
            key={g.num}
            style={{
              border: `1.5px solid ${VIZ.nodeBorder}`,
              borderRadius: 10,
              padding: '12px 14px',
              backgroundColor: VIZ.nodeBg,
              position: 'relative',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: g.color,
                  color: VIZ.selectedFg,
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {g.num}
              </span>
              <code style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.02em', wordBreak: 'break-all' }}>{g.title}</code>
            </div>
            <p style={{ fontSize: 12, margin: 0, opacity: 0.9, lineHeight: 1.4 }}>{g.desc}</p>
            <span
              style={{
                display: 'inline-block',
                marginTop: 8,
                fontSize: 11,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                padding: '2px 6px',
                borderRadius: 4,
                background: 'color-mix(in srgb, currentColor 8%, transparent)',
                opacity: 0.85,
                fontFamily: 'var(--mushi-font-mono, monospace)',
              }}
            >
              {g.tag}
            </span>
          </div>
        ))}
      </div>
      <p style={{ margin: '10px 0 0', fontSize: 12, opacity: 0.85, textAlign: 'center', fontFamily: 'var(--mushi-font-mono, monospace)' }}>
        Gates 1 and 2 read your ESLint report. Gates 3 to 6 compare what the Mushi Mushi server knows.
      </p>
    </div>
  )
}
