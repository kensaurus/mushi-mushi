import { RuleTester } from 'eslint'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — parser typings are loose at runtime
import tsParser from '@typescript-eslint/parser'

;(RuleTester as unknown as { describe: typeof describe }).describe = describe
;(RuleTester as unknown as { it: typeof it }).it = it

import rule, { findLayoutBoxes, isExemptFile } from './no-layout-box.js'

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { ecmaVersion: 2022, sourceType: 'module', ecmaFeatures: { jsx: true } },
  },
})

const PAGE = 'apps/admin/src/pages/OddPage.tsx'
const BOX = `export function OddPage() { return <div className="rounded-lg border border-edge p-4">a</div> }`

describe('no-layout-box', () => {
  // The same cases as the console's flat-layout.test.tsx scanner test: the two must agree.
  it('finds a neutral box and ignores a tone callout, a control and a hairline', () => {
    expect(findLayoutBoxes('<div className="rounded-lg border border-edge p-4">a</div>')).toHaveLength(1)
    expect(findLayoutBoxes('<div className="rounded-lg border border-warn-edge p-4">a</div>')).toHaveLength(0)
    expect(findLayoutBoxes('<button className="rounded-md border px-2">a</button>')).toHaveLength(0)
    expect(findLayoutBoxes('<div className="border-t rounded-sm">a</div>')).toHaveLength(0)
  })

  it('exempts the primitives, tests and overlays', () => {
    expect(isExemptFile('apps/admin/src/components/ui/layout.tsx')).toBe(true)
    expect(isExemptFile('apps/admin/src/components/FeedbackModal.tsx')).toBe(true)
    expect(isExemptFile('apps/admin/src/pages/OddPage.test.tsx')).toBe(true)
    expect(isExemptFile(PAGE)).toBe(false)
  })

  tester.run('no-layout-box', rule as never, {
    valid: [
      // A flat section and a hairline.
      { filename: PAGE, code: `export function OddPage() { return <Card className="p-4"><div className="border-t pt-2">a</div></Card> }` },
      // Up to the file's baseline.
      { filename: PAGE, code: BOX, options: [{ baseline: { 'pages/OddPage.tsx': 1 } }] },
      // Outside the console, and in a primitive.
      { filename: 'apps/docs/src/Thing.tsx', code: BOX },
      { filename: 'apps/admin/src/components/ui/layout.tsx', code: BOX },
      // A tinted callout keeps its edge.
      { filename: PAGE, code: `export function OddPage() { return <div className="rounded-md border border-danger-edge p-3">x</div> }` },
    ],
    invalid: [
      { filename: PAGE, code: BOX, errors: [{ messageId: 'box' }] },
      // Over the baseline: every box in the file is reported.
      {
        filename: 'C:\\repo\\apps\\admin\\src\\pages\\OddPage.tsx',
        code: `export function OddPage() { return <><div className="rounded-xl border p-4">a</div><section className={\`rounded-card border \${x}\`}>b</section></> }`,
        options: [{ baseline: { 'pages/OddPage.tsx': 1 } }],
        errors: [{ messageId: 'box' }, { messageId: 'box' }],
      },
    ],
  })
})
