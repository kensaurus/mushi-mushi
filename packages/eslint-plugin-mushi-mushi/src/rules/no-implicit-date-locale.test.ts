import { RuleTester } from 'eslint'
import { describe, it } from 'vitest'
// @ts-expect-error — parser typings are loose at runtime
import tsParser from '@typescript-eslint/parser'

;(RuleTester as unknown as { describe: typeof describe }).describe = describe
;(RuleTester as unknown as { it: typeof it }).it = it

import rule from './no-implicit-date-locale.js'

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { ecmaVersion: 2022, sourceType: 'module', ecmaFeatures: { jsx: true } },
  },
})

const err = [{ messageId: 'implicitLocale' }]

// Console review 2026-12-18 (U5): "On 12月17日, …" inside an English sentence.
describe('no-implicit-date-locale', () => {
  tester.run('no-implicit-date-locale', rule as never, {
    valid: [
      // An explicit locale.
      { code: `new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })` },
      { code: `d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })` },
      { code: `new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' })` },
      { code: `new Intl.RelativeTimeFormat('en', { numeric: 'auto' })` },
      { code: `new Date(at).toLocaleString('en-US')` },
      { code: `const CHART_LOCALE = 'en-US'; d.toLocaleDateString(CHART_LOCALE, { month: 'short' })` },
      // A number's grouping is not a date (the rule has no types: a bare call on a variable passes).
      { code: `n.toLocaleString()` },
      { code: `total.toLocaleString(undefined, { maximumFractionDigits: 2 })` },
      { code: `new Intl.NumberFormat()` },
    ],
    invalid: [
      { code: `new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })`, errors: err },
      { code: `d.toLocaleDateString()`, errors: err },
      { code: `new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })`, errors: err },
      { code: `new Date(at).toLocaleString()`, errors: err },
      { code: `when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit' })`, errors: err },
      { code: `new Intl.DateTimeFormat(undefined, { timeZone: 'UTC' })`, errors: err },
      { code: `Intl.DateTimeFormat()`, errors: err },
      { code: `new Intl.RelativeTimeFormat()`, errors: err },
      { code: `d['toLocaleDateString'](undefined)`, errors: err },
    ],
  })
})
