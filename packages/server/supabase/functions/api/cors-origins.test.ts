import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'

import {
  CONSOLE_ORIGIN,
  adminOriginAllowlist,
  allowsLocalhostOrigins,
  docsOriginAllowlist,
  migrationsProgressOrigins,
  originMatcher,
} from './cors-origins.ts'

const isLocal = (o: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(o)

Deno.test('console routes trust only the console origin by default', () => {
  assertEquals(CONSOLE_ORIGIN, 'https://mushi.kensaur.us')
  assertEquals(adminOriginAllowlist({}), ['https://mushi.kensaur.us'])
})

Deno.test('the shared kensaur.us origin is not trusted for console routes', () => {
  const allow = originMatcher(adminOriginAllowlist({}))
  assertEquals(allow('https://kensaur.us'), null)
  assertEquals(allow('https://www.kensaur.us'), null)
  assertEquals(allow('https://mushi.kensaur.us'), 'https://mushi.kensaur.us')
})

Deno.test('production allowlists hold no localhost origins', () => {
  for (const list of [adminOriginAllowlist({}), docsOriginAllowlist({}), migrationsProgressOrigins({})]) {
    assertEquals(list.filter(isLocal), [])
  }
  const allow = originMatcher(adminOriginAllowlist({}))
  for (const port of [3000, 5173, 5180, 6464, 6465, 6466]) {
    assertEquals(allow(`http://localhost:${port}`), null)
    assertEquals(allow(`http://127.0.0.1:${port}`), null)
  }
})

Deno.test('localhost dev ports need an explicit opt-in', () => {
  assertEquals(allowsLocalhostOrigins({}), false)
  assertEquals(allowsLocalhostOrigins({ allowLocalhost: '0' }), false)
  assertEquals(allowsLocalhostOrigins({ allowLocalhost: 'false' }), false)
  assertEquals(allowsLocalhostOrigins({ allowLocalhost: '1' }), true)
  assertEquals(allowsLocalhostOrigins({ allowLocalhost: 'TRUE' }), true)
  const admin = adminOriginAllowlist({ allowLocalhost: '1' })
  assert(admin.includes('http://localhost:6464'))
  assert(admin.includes('http://127.0.0.1:5173'))
  assert(docsOriginAllowlist({ allowLocalhost: '1' }).includes('http://localhost:3000'))
})

Deno.test('operators add origins; a wildcard entry is ignored', () => {
  const admin = adminOriginAllowlist({ adminAllowlist: ' https://ops.example.com/ , *, https://b.example.com' })
  assertEquals(admin, ['https://mushi.kensaur.us', 'https://ops.example.com', 'https://b.example.com'])
  assertEquals(originMatcher(admin)('*'), null)
  assertEquals(originMatcher(admin)(''), null)
})

Deno.test('the docs site reaches only the migration routes', () => {
  const migrations = originMatcher(migrationsProgressOrigins({}))
  assertEquals(migrations('https://kensaur.us'), 'https://kensaur.us')
  assertEquals(migrations('https://mushi.kensaur.us'), 'https://mushi.kensaur.us')
  assertEquals(migrations('https://evil.example.com'), null)
  assertEquals(originMatcher(adminOriginAllowlist({}))('https://kensaur.us'), null)
})
