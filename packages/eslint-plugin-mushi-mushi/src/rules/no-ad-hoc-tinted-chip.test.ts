import { RuleTester } from 'eslint'
import { describe, it } from 'vitest'
// @ts-expect-error — parser typings are loose at runtime
import tsParser from '@typescript-eslint/parser'

;(RuleTester as unknown as { describe: typeof describe }).describe = describe
;(RuleTester as unknown as { it: typeof it }).it = it

import rule from './no-ad-hoc-tinted-chip.js'

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    },
  },
})

const file = 'apps/admin/src/pages/ScreensPage.tsx'

describe('no-ad-hoc-tinted-chip', () => {
  tester.run('no-ad-hoc-tinted-chip', rule as never, {
    valid: [
      // The primitives.
      { filename: file, code: `<Badge tone="danger">Serious</Badge>` },
      { filename: file, code: `<ScoreBadge score={3} />` },
      // An icon well or a step number is a fixed square, not a label.
      { filename: file, code: '<span className={`inline-flex h-5 w-5 rounded-full ${CHIP_TONE.brand}`}>1</span>' },
      { filename: file, code: '<span className={`size-9 rounded-lg ${CHIP_TONE.info}`} />' },
      // A banner is a block, not an inline label.
      { filename: file, code: '<div className={`rounded-md p-3 text-sm ${CHIP_TONE.warn}`}>Heads up</div>' },
      { filename: file, code: `<p className="rounded-sm p-2 text-2xs bg-warn-muted text-warn-foreground border border-warn/25">x</p>` },
      // Neutral is an outlined tag on the panel colour, not a tint: code and kbd may wear it.
      { filename: file, code: '<code className={`rounded-sm px-1 font-mono text-2xs ${CHIP_TONE.neutral}`}>main</code>' },
      // A page map that sets only text colour, on an unpadded element.
      { filename: file, code: '<span className={`text-2xs ${LEVEL_CLASS[l]}`}>x</span>' },
      // A tone variable on an unpadded line of text is a coloured word, not a chip.
      { filename: file, code: '<span className={`text-2xs ${tone}`}>x</span>' },
      // className passed through is the caller's business.
      { filename: file, code: '<span className={`rounded-sm px-1 text-2xs ${className}`}>x</span>' },
      // A dot, not text.
      { filename: file, code: `<span className="size-2 rounded-full bg-ok" />` },
      // A tint on hover only.
      { filename: file, code: `<span className="text-2xs text-fg hover:bg-ok-muted">x</span>` },
      // Allowlisted with a reason.
      {
        filename: file,
        code: '// mushi-mushi-allowlist: a diff gutter mark, not a label\n<span className={`px-1 ${CHIP_TONE.ok}`}>+</span>',
      },
      // Outside the console.
      { filename: 'apps/docs/src/x.tsx', code: '<span className={`px-1 ${CHIP_TONE.ok}`}>x</span>' },
    ],
    invalid: [
      {
        filename: file,
        code: '<span className={`rounded-sm px-1 py-px text-2xs ${CHIP_TONE.danger}`}>Serious</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: '<span className={`text-3xs ${runStatusChipTone(status)}`}>{status}</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: `<code className={CHIP_TONE.info}>main</code>`,
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: '<span className={`rounded-sm px-1 ${STATUS_SOFT[s]} text-2xs`}>x</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: `<span className="rounded-sm border border-danger/50 bg-danger-muted px-1 text-3xs font-bold text-danger-foreground">KEV</span>`,
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: `<span className="rounded-sm px-1.5 text-2xs bg-ok/15 text-ok">ok</span>`,
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: '<span className={`inline-flex rounded-sm px-2 py-0.5 text-2xs ${BUG_STATE_TONE[state] ?? BUG_STATE_TONE.new}`}>{label}</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        // const tone = BUG_STATE_TONE[s]; …${tone}: the bug page's "Merged" chip reached the tint this way.
        filename: file,
        code: '<span className={`inline-flex rounded-sm px-2 py-0.5 text-xs font-semibold ${tone}`}>{label}</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
      {
        filename: file,
        code: '<span className={`rounded px-1.5 py-0.5 text-3xs ${meta.pill}`}>x</span>',
        errors: [{ messageId: 'adHocTintedChip' }],
      },
    ],
  })
})
