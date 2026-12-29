/**
 * FILE: pq-repo-scan.test.ts
 * PURPOSE: The repo layers of post-quantum readiness (ADR 0136, _shared/pq-check/repo-scan.ts) on
 *          real-looking files: database TLS turned off, Capacitor with CapacitorHttp on, OkHttp
 *          CertificatePinner, Node pins from SAM, Serverless and CI. Hits are path:line only, and
 *          .env files are never read. detectRuntimes (vuln-watch) is unchanged by the new reader.
 */
import { describe, expect, it } from 'vitest'
import { isNeverRead, pickScanPaths, scanRepoPq, versionAtLeast } from '../../supabase/functions/_shared/pq-check/repo-scan.ts'
import { detectDeployRuntimes, detectRuntimes } from '../../supabase/functions/_shared/runtime-detect.ts'

const DB_TS = [
  "import { Pool } from 'pg'",
  '',
  'export const pool = new Pool({',
  '  connectionString: process.env.DATABASE_URL,',
  '  ssl: { rejectUnauthorized: false },',
  '})',
].join('\n')

const MIGRATE_SH = [
  '#!/usr/bin/env bash',
  '# psql "$DATABASE_URL" is how we used to do it',
  'psql "postgresql://postgres:hunter2@db.abcdefghijklmnopqrst.supabase.co:5432/postgres?sslmode=require" -f schema.sql',
].join('\n')

const PLAIN_CLIENT = "import postgres from 'postgres'\nconst sql = postgres(process.env.DATABASE_URL!)\nexport default sql\n"

const CAPACITOR = [
  "import type { CapacitorConfig } from '@capacitor/cli'",
  'const config: CapacitorConfig = {',
  "  appId: 'com.example.app',",
  '  plugins: {',
  '    CapacitorHttp: {',
  '      enabled: true,',
  '    },',
  '  },',
  '}',
  'export default config',
].join('\n')

const PINNER_KT = [
  'val pinner = CertificatePinner.Builder()',
  '  .add("api.example.com", "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")',
  '  .build()',
].join('\n')

const SIGNER_TS = "import { createSign } from 'node:crypto'\nexport function sign(data: string, key: string) {\n  const s = createSign('SHA256')\n  s.update(data)\n  return s.sign(key)\n}\n"

describe('database TLS', () => {
  it('finds rejectUnauthorized: false and sslmode=require by path and line, never the text', () => {
    const facts = scanRepoPq({ 'src/lib/db.ts': DB_TS, 'scripts/migrate.sh': MIGRATE_SH }, [])
    expect(facts.dbTls).toEqual([
      // psql with a URL that says require: the line counts once, as the weaker sslmode
      { path: 'scripts/migrate.sh', line: 3, kind: 'weak_sslmode' },
      { path: 'src/lib/db.ts', line: 5, kind: 'no_verify' },
    ])
    // The password on the psql line never leaves the scan.
    expect(JSON.stringify(facts)).not.toContain('hunter2')
  })

  it('flags a client with no ssl option as worth a look, and skips commented lines', () => {
    const facts = scanRepoPq({ 'src/db/client.ts': PLAIN_CLIENT, 'src/old.ts': '// ssl: false\n' }, [])
    expect(facts.dbTls).toEqual([{ path: 'src/db/client.ts', line: 2, kind: 'client_no_ssl' }])
  })

  it('a connection that says sslmode=verify-full is fine', () => {
    const facts = scanRepoPq({ 'scripts/dump.sh': 'psql "postgresql://u@h/db?sslmode=verify-full&sslrootcert=ca.crt" -c "select 1"\n' }, [])
    expect(facts.dbTls).toEqual([])
  })
})

describe('mobile stack and pinning', () => {
  it('Capacitor with CapacitorHttp: { enabled: true } routes Android requests through the OS stack', () => {
    const facts = scanRepoPq({ 'capacitor.config.ts': CAPACITOR }, ['capacitor.config.ts', 'android/app/build.gradle', 'ios/App/Podfile'])
    expect(facts.mobile.capacitor).toBe(true)
    expect(facts.mobile.capacitorHttp).toEqual({ path: 'capacitor.config.ts', line: 5, kind: 'found' })
    expect(facts.mobile.hasAndroid).toBe(true)
    expect(facts.mobile.hasIos).toBe(true)
  })

  it('reads OkHttp and the bundled Conscrypt version from Gradle', () => {
    const gradle = "dependencies {\n  implementation 'com.squareup.okhttp3:okhttp:4.12.0'\n  implementation 'org.conscrypt:conscrypt-android:2.7.1'\n}\n"
    const facts = scanRepoPq({ 'android/app/build.gradle': gradle }, ['android/app/build.gradle'])
    expect(facts.mobile.okhttp).toEqual({ path: 'android/app/build.gradle', line: 2, kind: 'found' })
    expect(facts.mobile.conscrypt).toEqual({ version: '2.7.1', hit: { path: 'android/app/build.gradle', line: 3, kind: 'found' } })
    expect(versionAtLeast('2.7.1', '2.7')).toBe(true)
    expect(versionAtLeast('2.5.2', '2.7')).toBe(false)
  })

  it('finds an OkHttp CertificatePinner and an Android pin-set', () => {
    const nsc = '<network-security-config>\n  <domain-config>\n    <pin-set expiration="2027-01-01">\n      <pin digest="SHA-256">abc=</pin>\n    </pin-set>\n  </domain-config>\n</network-security-config>\n'
    const facts = scanRepoPq({ 'android/app/src/main/java/com/example/Net.kt': PINNER_KT, 'android/app/src/main/res/xml/network_security_config.xml': nsc }, [])
    expect(facts.pinning).toEqual([
      { path: 'android/app/src/main/java/com/example/Net.kt', line: 1, kind: 'okhttp_pinner' },
      { path: 'android/app/src/main/res/xml/network_security_config.xml', line: 3, kind: 'network_security_config' },
    ])
  })
})

describe('own keys and runtimes', () => {
  it('lists signing code as information', () => {
    expect(scanRepoPq({ 'src/lib/sign.ts': SIGNER_TS }, []).ownKeys).toEqual([{ path: 'src/lib/sign.ts', line: 3, kind: 'create_sign' }])
  })

  it('leaves out test files: a key made for a test is not the app\'s (2026-12-29)', () => {
    expect(scanRepoPq({ 'src/lib/sign.test.ts': SIGNER_TS, 'src/__tests__/keys.ts': SIGNER_TS }, []).ownKeys).toEqual([])
  })

  it('reads Node from .nvmrc, a SAM template, serverless.yml and a CI node-version; engines floors are left out', () => {
    const facts = scanRepoPq({
      '.nvmrc': 'v22.21.0\n',
      'package.json': JSON.stringify({ engines: { node: '>=18' } }),
      'infra/template.yaml': 'Globals:\n  Function:\n    Runtime: nodejs20.x\n',
      'serverless.yml': 'provider:\n  name: aws\n  runtime: nodejs22.x\n',
      '.github/workflows/ci.yml': "jobs:\n  t:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: '24'\n",
    }, [])
    expect(facts.node.map((p) => [p.source, p.version, p.how])).toEqual([
      ['.nvmrc', '22.21.0', 'nvmrc'],
      ['infra/template.yaml', '20', 'lambda_runtime'],
      ['serverless.yml', '22', 'lambda_runtime'],
      ['.github/workflows/ci.yml', '24', 'workflow_node_version'],
    ])
  })

  it('detectRuntimes, which vuln-watch reads, does not pick up the deploy pins', () => {
    const files = { 'serverless.yml': 'provider:\n  runtime: nodejs18.x\n', '.github/workflows/ci.yml': 'node-version: 18\n' }
    expect(detectRuntimes(files)).toEqual([])
    expect(detectDeployRuntimes(files)).toHaveLength(2)
  })
})

describe('which files are read', () => {
  it('never .env files or key material, config first, and says when the cap cut the list', () => {
    expect(isNeverRead('.env.production')).toBe(true)
    expect(isNeverRead('certs/server.key')).toBe(true)
    const entries = [
      { path: '.env', size: 10 },
      { path: 'node_modules/pg/lib/client.js', size: 10 },
      { path: 'src/components/Button.tsx', size: 10 },
      { path: 'src/lib/db.ts', size: 10 },
      { path: 'package.json', size: 10 },
      { path: 'capacitor.config.ts', size: 10 },
    ]
    expect(pickScanPaths(entries)).toEqual({ paths: ['capacitor.config.ts', 'package.json', 'src/lib/db.ts'], partial: false })
    expect(pickScanPaths(entries, 2)).toEqual({ paths: ['capacitor.config.ts', 'package.json'], partial: true })
  })

  it('reads code named for databases, keys or TLS, camelCase included, and not look-alikes', () => {
    const names = ['src/lib/supabaseClient.ts', 'android/app/src/main/java/com/x/NetworkModule.kt', 'server/db/pool.ts', 'src/Feedback.tsx', 'src/keyboard.ts', 'src/apiHandler.ts', 'Dockerfile.dockerignore']
    expect(pickScanPaths(names.map((path) => ({ path, size: 10 }))).paths.sort()).toEqual(['android/app/src/main/java/com/x/NetworkModule.kt', 'server/db/pool.ts', 'src/lib/supabaseClient.ts'])
  })

  it('config files cannot crowd code out of the cap', () => {
    const entries = [
      ...Array.from({ length: 70 }, (_, i) => ({ path: `.github/workflows/w${String(i).padStart(2, '0')}.yml`, size: 10 })),
      ...Array.from({ length: 50 }, (_, i) => ({ path: `src/db/q${String(i).padStart(2, '0')}.ts`, size: 10 })),
    ]
    const pick = pickScanPaths(entries)
    expect(pick.paths).toHaveLength(80)
    expect(pick.paths.filter((p) => p.startsWith('src/db/'))).toHaveLength(40)
    expect(pick.partial).toBe(true)
  })
})
