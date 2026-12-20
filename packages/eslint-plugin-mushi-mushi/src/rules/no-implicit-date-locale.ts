/**
 * Rule: `mushi-mushi/no-implicit-date-locale`
 *
 * A date or a time formatted with the browser's locale prints that locale's words inside English
 * copy: a Japanese browser showed "On 12月17日, 58 reports moved …" on the console's Promises page
 * (console review 2026-12-18, U5). The console's copy is English, so its dates are too:
 * `consoleDate` / `consoleClock` / `consoleWeekday` (apps/admin/src/lib/format.ts), or an explicit
 * locale such as `'en-GB'`.
 *
 * Flags, when the locale argument is missing, `undefined` or `[]` (all three mean "the browser's"):
 *   - `x.toLocaleDateString(…)` and `x.toLocaleTimeString(…)`;
 *   - `new Intl.DateTimeFormat(…)` / `Intl.DateTimeFormat(…)` and `Intl.RelativeTimeFormat`;
 *   - `x.toLocaleString(…)` when `x` is written `new Date(…)`, or when its options object names a
 *     date or time field (`month`, `hour`, `timeZone`, …).
 *
 * Limit: the rule has no type information. A bare `d.toLocaleString()` on a Date held in a variable
 * is not told apart from a number's `n.toLocaleString()` (hundreds of those are fine), so it passes.
 *
 * Off in the `internal` preset: the SDK widgets follow their host's locale on purpose. The console's
 * ESLint config turns it on.
 */

import type { Rule } from 'eslint'
import type { CallExpression, Expression, NewExpression, Node, SpreadElement } from 'estree'

const DATE_METHODS = new Set(['toLocaleDateString', 'toLocaleTimeString'])
const INTL_DATE = new Set(['DateTimeFormat', 'RelativeTimeFormat'])
const DATE_OPTION_KEYS = new Set([
  'weekday', 'era', 'year', 'month', 'day', 'hour', 'minute', 'second', 'fractionalSecondDigits',
  'timeZone', 'timeZoneName', 'hour12', 'hourCycle', 'dateStyle', 'timeStyle', 'dayPeriod',
])

/** No locale argument, `undefined`, or `[]`: the browser's locale. */
function isImplicitLocale(args: ReadonlyArray<Expression | SpreadElement>): boolean {
  const first = args[0]
  if (!first) return true
  if (first.type === 'Identifier' && first.name === 'undefined') return true
  if (first.type === 'ArrayExpression' && first.elements.length === 0) return true
  return false
}

function propertyName(node: Node): string | null {
  if (node.type !== 'MemberExpression') return null
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return node.property.value
  return null
}

function isNewDate(node: Node): boolean {
  return node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'Date'
}

function namesDateOption(arg: Expression | SpreadElement | undefined): boolean {
  if (!arg || arg.type !== 'ObjectExpression') return false
  return arg.properties.some((p) => {
    if (p.type !== 'Property') return false
    const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' ? String(p.key.value) : null
    return key != null && DATE_OPTION_KEYS.has(key)
  })
}

function isIntlDate(callee: Node): string | null {
  if (callee.type !== 'MemberExpression') return null
  if (callee.object.type !== 'Identifier' || callee.object.name !== 'Intl') return null
  const name = propertyName(callee)
  return name && INTL_DATE.has(name) ? name : null
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: "Disallow date and time formatting with the browser's locale: the console's copy is English.",
    },
    messages: {
      implicitLocale:
        "{{call}} with no locale prints the browser's language inside English copy (e.g. 12月17日). Use consoleDate / consoleClock / consoleWeekday from lib/format.ts, or pass a locale such as 'en-GB'.",
    },
    schema: [],
  },

  create(context) {
    function check(node: CallExpression | NewExpression) {
      const intl = isIntlDate(node.callee as Node)
      if (intl) {
        if (isImplicitLocale(node.arguments as Array<Expression | SpreadElement>)) {
          context.report({ node: node as unknown as Node, messageId: 'implicitLocale', data: { call: `Intl.${intl}` } })
        }
        return
      }
      if (node.type !== 'CallExpression') return
      const method = propertyName(node.callee as Node)
      if (!method) return
      const args = node.arguments as Array<Expression | SpreadElement>
      if (!isImplicitLocale(args)) return
      const object = (node.callee as { object: Node }).object
      const isDate =
        DATE_METHODS.has(method) || (method === 'toLocaleString' && (isNewDate(object) || namesDateOption(args[1])))
      if (isDate) context.report({ node: node as unknown as Node, messageId: 'implicitLocale', data: { call: method } })
    }
    return {
      CallExpression(node: Node) {
        check(node as CallExpression)
      },
      NewExpression(node: Node) {
        check(node as NewExpression)
      },
    }
  },
}

export default rule
