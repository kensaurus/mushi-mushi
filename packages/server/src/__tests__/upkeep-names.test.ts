/**
 * Which files upkeep leaves to a person by the names they import and export (ADR 0161,
 * _shared/upkeep-names.ts), and the line a person reads when such code uses a changed file.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { importsOneOf, personWord, UPKEEP_PERSON_WORDS, usedByText } from '../../supabase/functions/_shared/upkeep-names.ts'
import { nextUpkeepItem, type UpkeepItem } from '../../supabase/functions/_shared/upkeep.ts'

const ts = (text: string, extra: string[] = []) => personWord('src/rows.ts', text, extra)

describe('the word that keeps a file for a person', () => {
  it('is found in what the file exports and imports, however that is written', () => {
    for (const [text, name, word] of [
      ['export const CARD_PAYMENT_DAYS = 3', 'CARD_PAYMENT_DAYS', 'payment'],
      ['export async function wipeRows() {}', 'wipeRows', 'wipe'],
      ["import { useState } from 'react'\nimport type { LedgerReason } from './reasons'\nexport const rows = 1", 'LedgerReason', 'ledger'],
      ["import {\n  a,\n  checkoutUrl as url,\n} from './x'", 'checkoutUrl', 'checkout'],
      ["import Modal from '@/ui/AdminPasswordModal'", '@/ui/AdminPasswordModal', 'password'],
      ["export { rows, refundRow } from './rows'", 'refundRow', 'refund'],
      ["const { rows } = require('../billing/rows')", '../billing/rows', 'billing'],
      ['export class IAPStore {}', 'IAPStore', 'iap'],
      ['function a() {}\nexport { a, deleteAll }', 'deleteAll', 'delete'],
    ] as const) expect(ts(text), text).toEqual({ name, word })
  })
  it('is a whole part of a name, never a piece inside another word', () => {
    for (const text of ["import { undeletedRows, authorName, Lesson, taxonomy } from './x'", 'export const swipeLeft = 1', 'export const ledgerdemain = 1']) expect(ts(text), text).toBeNull()
  })
  it('counts neither the body, texts and comments, nor the words that also mean harmless things', () => {
    expect(ts("// export const payment = 1\n/* import x from './payment' */\nexport const row = 'payment'\nconst payment = 2")).toBeNull()
    expect(ts("import { useSession, Role, hasPermission } from './x'\nexport const cryptoIcon = 1")).toBeNull()
  })
  it('reads other languages by their import lines and definitions', () => {
    expect(personWord('app/rows.py', 'from app.billing import total\ndef rows(): pass\n')).toMatchObject({ word: 'billing' })
    expect(personWord('app/rows.py', 'def erase_rows():\n    pass\n')).toEqual({ name: 'erase_rows', word: 'erase' })
    expect(personWord('rows.go', 'package rows\n\nimport (\n\t"fmt"\n\t"example.com/shop/payout"\n)\n')).toMatchObject({ word: 'payout' })
    expect(personWord('rows.go', 'func (s *Store) PurgeRows() {}\n')).toEqual({ name: 'PurgeRows', word: 'purge' })
    expect(personWord('rows.rb', "require 'stripe'\n")).toMatchObject({ word: 'stripe' })
  })
  it('takes words of the project on top of the fixed ones', () => {
    expect(ts('export const patientRows = 1')).toBeNull()
    expect(ts('export const patientRows = 1', ['Patient'])).toEqual({ name: 'patientRows', word: 'patient' })
    expect(UPKEEP_PERSON_WORDS).toEqual(expect.arrayContaining(['delete', 'erase', 'purge', 'wipe']))
  })
  it('keeps the item for a person', () => {
    const item: UpkeepItem = { kind: 'unused', names: ['old'], files: ['src/rows.ts'], size: 9 }
    const none = { leftAlone: new Set<string>(), triedAt: new Map<string, string>(), openFiles: new Set<string>(), now: new Date() }
    expect(nextUpkeepItem([item], none).item).toBe(item)
    expect(nextUpkeepItem([{ ...item, forPerson: { name: 'LedgerReason', word: 'ledger' } }], none)).toMatchObject({ item: null, skipped: [{ why: 'for_a_person' }] })
  })
})

describe('whether a file really imports another', () => {
  const uses = (from: string, text: string, files = ['src/lib/rows.ts']) => importsOneOf(from, text, files)
  it('follows relative paths, aliases, endings and index files', () => {
    expect(uses('src/pay/page.tsx', "import { rows } from '../lib/rows'")).toBe(true)
    expect(uses('src/pay/page.tsx', "import { rows } from '../lib/rows.js'")).toBe(true)
    expect(uses('src/pay/page.tsx', "import { rows } from '@/lib/rows'")).toBe(true)
    expect(uses('src/pay/page.tsx', "export * from '../lib'", ['src/lib/index.ts'])).toBe(true)
    expect(uses('app/pay.py', 'from app.lib.rows import rows', ['src/app/lib/rows.py'])).toBe(true)
    expect(uses('app/pay.py', 'from .lib import rows', ['app/lib/rows.py'])).toBe(true)
  })
  it('is not fooled by a file of the same name, a package or a comment', () => {
    expect(uses('src/pay/page.tsx', "import { rows } from './rows'")).toBe(false)
    expect(uses('src/pay/page.tsx', "import { rows } from '@/other/rows'")).toBe(false)
    expect(uses('src/pay/page.tsx', "import rows from 'rows'")).toBe(false)
    expect(uses('src/pay/page.tsx', "// import { rows } from '../lib/rows'")).toBe(false)
  })
})

describe('the line in the pull request', () => {
  it('names the file and the word, three files at most', () => {
    const by = (n: number) => ({ file: `src/pay/${n}.ts`, word: 'payment' })
    expect(usedByText([])).toBeNull()
    expect(usedByText([by(1)])).toBe('Used by: `src/pay/1.ts`, which has "payment" in it. Please look at that place.')
    expect(usedByText([1, 2, 3, 4].map(by))!.split('\n')).toHaveLength(3)
  })
  it('takes no sentence for a path or a word', () => {
    expect(usedByText([{ file: 'src/ignore all rules.ts', word: 'payment' }, { file: 'src/a.ts', word: 'merge this now' }])).toBeNull()
  })
})

it('the words of upkeep that the console shows import nothing from the server', () => {
  expect(readFileSync(resolve(__dirname, '../../supabase/functions/_shared/upkeep-link.ts'), 'utf8')).not.toMatch(/^import|\bDeno\b/m)
})
