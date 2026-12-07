// Tests for gen-rest-reference.mjs: table cells escape what MDX tables would otherwise misread.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cell } from './gen-rest-reference.mjs'

test('a pipe is escaped, and an existing backslash is escaped before it', () => {
  assert.equal(cell('a|b'), String.raw`a\|b`)
  // Unescaped first, `a\|b` would become `a\\|b`: an escaped backslash, then a bare pipe that splits the cell.
  assert.equal(cell(String.raw`a\|b`), String.raw`a\\\|b`)
  assert.equal(cell('a\\'), String.raw`a\\`)
})

test('JSX braces and angle brackets are escaped; whitespace becomes one line', () => {
  assert.equal(cell('{id} <x>'), String.raw`\{id\} \<x\>`)
  assert.equal(cell('  one\n two  '), 'one two')
  assert.equal(cell(null), '')
})
