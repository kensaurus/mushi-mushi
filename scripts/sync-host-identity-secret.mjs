#!/usr/bin/env node
/**
 * sync-host-identity-secret.mjs
 *
 * Operator helper: read whether an app has an identity secret, or mint a new one
 * (--rotate) and print it with the place that app reads it from. The new secret
 * goes to stdout, once: do not run this in CI.
 *
 * --rotate replaces the live secret at once. Reports signed with the old one are
 * refused until the app has the new one, so an app that is not in APPS below is
 * refused before the server is asked anything.
 *
 * Usage:
 *   MUSHI_ADMIN_JWT=eyJ... node scripts/sync-host-identity-secret.mjs --project 6e7e0c3a-...
 *   MUSHI_ADMIN_JWT=eyJ... node scripts/sync-host-identity-secret.mjs --project 6e7e0c3a-... --rotate
 *
 * Requires a JWT from an admin console session (Settings → copy token) or
 * `supabase auth` — not an API key.
 */

const API_BASE =
  process.env.MUSHI_API_ENDPOINT ??
  'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

/**
 * Where each app reads the pair it signs with (the secret and its project id), read in the app's
 * own code. An app belongs here once it has a function that signs; the-wanting-mind and
 * help-her-take-photo had none on 2027-01-01.
 */
const APPS = new Map([
  ['6e7e0c3a-a777-4f1e-a699-6515993cf3bd', {
    slug: 'yen-yen',
    where:
      'one row in its database, private.mushi_identity_config. The edge secrets MUSHI_IDENTITY_SECRET and\n' +
      'MUSHI_PROJECT_ID count only when that row is missing, so do not set them instead.',
    block: (secret, project) =>
      `update private.mushi_identity_config\n   set identity_secret = '${secret.replaceAll("'", "''")}', mushi_project_id = '${project}'\n where singleton;`,
    then: 'Deploy mushi-identity-token and account-deletion again: a running copy keeps the old secret.',
  }],
  ['542b34e0-019e-41fe-b900-7b637717bb86', {
    slug: 'glot.it',
    where: 'the edge secrets MUSHI_IDENTITY_SECRET and MUSHI_PROJECT_ID of its own Supabase project\n(function glot-mushi-identity-token).',
    block: (secret, project) => `MUSHI_IDENTITY_SECRET="${secret}"\nMUSHI_PROJECT_ID="${project}"`,
    then: 'Set both together: the token names the project and is signed with its secret.',
  }],
])

function parseArgs(argv) {
  const out = { project: null, rotate: false }
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--project' && argv[i + 1]) out.project = argv[++i]
    else if (argv[i] === '--rotate') out.rotate = true
  }
  return out
}

async function main() {
  const { project, rotate } = parseArgs(process.argv)
  const jwt = process.env.MUSHI_ADMIN_JWT
  if (!project) {
    console.error('Usage: MUSHI_ADMIN_JWT=... node scripts/sync-host-identity-secret.mjs --project <uuid> [--rotate]')
    process.exit(1)
  }
  const app = APPS.get(project)
  if (!app) {
    const known = [...APPS].map(([id, { slug }]) => `  ${id}  ${slug}`).join('\n')
    console.error(`No place is known where ${project} reads its identity secret. Nothing was changed.\nKnown apps:\n${known}`)
    process.exit(1)
  }
  if (!jwt) {
    console.error('Missing MUSHI_ADMIN_JWT (admin session JWT, not API key).')
    process.exit(1)
  }

  const path = `/v1/admin/projects/${project}/identity-secret`
  const method = rotate ? 'POST' : 'GET'

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
      'X-Mushi-Project-Id': project,
    },
  })

  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    console.error(`API ${method} ${path} → ${res.status}`, body?.error?.message ?? body)
    process.exit(1)
  }

  const data = body.data ?? body
  if (rotate && data.secret) {
    console.log(`\n# The new secret of ${app.slug}, shown once. Keep it out of git.\n`)
    console.log(app.block(data.secret, project))
    console.log(`\n${app.then}`)
  } else {
    console.log(JSON.stringify({ configured: data.configured, createdAt: data.createdAt ?? null }, null, 2))
    if (!data.configured) {
      console.log('\nRun with --rotate to mint a new secret.\n')
    }
  }

  console.log(`\n${app.slug} reads it from ${app.where}\n`)
}

main().catch((err) => {
  console.error(err.message ?? err)
  process.exit(1)
})
