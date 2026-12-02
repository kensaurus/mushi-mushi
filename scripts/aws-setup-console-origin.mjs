#!/usr/bin/env node
/**
 * FILE: scripts/aws-setup-console-origin.mjs
 * PURPOSE: Set up, idempotently, the console's own origin
 *          https://mushi.kensaur.us (ADR 0091) and verify it.
 *
 * The console used to run at https://kensaur.us/mushi-mushi/admin/, an origin
 * shared with other apps. This script owns everything the move needs on AWS.
 * It never reads or writes the shared kensaur.us distribution (E246VQ1C9QYZVB,
 * owned by kensaurus/kensaur.us `infra/edge/`): the old path keeps its
 * behaviours and only gets new files from deploy-admin.yml.
 *
 *   1. CloudFront Functions mushi-console-router (viewer-request: SPA
 *      rewrite, canonical host) and mushi-console-headers (viewer-response:
 *      CSP and security headers). Code from scripts/cloudfront-mushi-console-*.js.
 *   2. A CloudFront distribution for mushi.kensaur.us: the issued
 *      kensaur.us wildcard certificate, origin = bucket kensaur.us-mushi-mushi
 *      under /console through the existing OAC, no CustomErrorResponses.
 *   3. Bucket policy: a statement letting ONLY that distribution read console/*.
 *   4. Deploy role policy (GitHubActionsS3CloudFrontDeploy, attached only to
 *      github-actions-mushi-mushi-deploy): invalidate the new distribution,
 *      publish the two console functions, find the distribution by alias.
 *   5. Route 53: A + AAAA alias records mushi.kensaur.us → the distribution.
 *
 * MODES
 *   node scripts/aws-setup-console-origin.mjs            plan only (read-only, default)
 *   node scripts/aws-setup-console-origin.mjs --apply    make the changes, then plan again
 *   node scripts/aws-setup-console-origin.mjs --verify   live HTTP checks of the new origin,
 *                                                        the old path and the API's CORS
 *
 * Run AWS commands from PowerShell or node, not Git Bash (path rewriting).
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripSource } from './build-cf-function.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const CONSOLE_HOST = 'mushi.kensaur.us'
export const ACCOUNT_ID = '590715976857'
export const BUCKET = 'kensaur.us-mushi-mushi'
export const BUCKET_REGION = 'ap-northeast-1'
export const CONSOLE_PREFIX = 'console'
export const OAC_ID = 'E3GKBAWUSWI1UA'
export const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6'
export const CLOUDFRONT_ZONE_ID = 'Z2FDTNDATAQYW2'
export const DEPLOY_POLICY_ARN = `arn:aws:iam::${ACCOUNT_ID}:policy/GitHubActionsS3CloudFrontDeploy`
export const ROUTER_FN = 'mushi-console-router'
export const HEADERS_FN = 'mushi-console-headers'
export const ORIGIN_ID = 'mushi-console-s3'
export const BUCKET_SID = 'AllowConsoleOriginOAC'
export const DEPLOY_SID_INVALIDATE = 'InvalidateConsoleOrigin'
export const DEPLOY_SID_FUNCTIONS = 'ConsoleOriginFunctionCode'
export const DEPLOY_SID_FIND = 'FindConsoleDistribution'
export const COMMENT = 'Mushi Mushi console - mushi.kensaur.us (ADR 0091)'
const API_URL = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'

const distArn = (id) => `arn:aws:cloudfront::${ACCOUNT_ID}:distribution/${id}`
const fnArn = (name) => `arn:aws:cloudfront::${ACCOUNT_ID}:function/${name}`

// ── Pure builders (unit-tested in aws-setup-console-origin.test.mjs) ─────────

/** The distribution config this script wants. */
export function desiredDistributionConfig({ certArn, routerArn, headersArn, callerReference }) {
  return {
    CallerReference: callerReference,
    Comment: COMMENT,
    Enabled: true,
    Aliases: { Quantity: 1, Items: [CONSOLE_HOST] },
    DefaultRootObject: 'index.html',
    HttpVersion: 'http2and3',
    IsIPV6Enabled: true,
    PriceClass: 'PriceClass_All',
    Origins: {
      Quantity: 1,
      Items: [
        {
          Id: ORIGIN_ID,
          DomainName: `${BUCKET}.s3.${BUCKET_REGION}.amazonaws.com`,
          OriginPath: `/${CONSOLE_PREFIX}`,
          CustomHeaders: { Quantity: 0 },
          S3OriginConfig: { OriginAccessIdentity: '' },
          OriginAccessControlId: OAC_ID,
          ConnectionAttempts: 3,
          ConnectionTimeout: 10,
        },
      ],
    },
    DefaultCacheBehavior: {
      TargetOriginId: ORIGIN_ID,
      ViewerProtocolPolicy: 'redirect-to-https',
      AllowedMethods: { Quantity: 2, Items: ['GET', 'HEAD'], CachedMethods: { Quantity: 2, Items: ['GET', 'HEAD'] } },
      Compress: true,
      CachePolicyId: CACHING_OPTIMIZED,
      FunctionAssociations: {
        Quantity: 2,
        Items: [
          { EventType: 'viewer-request', FunctionARN: routerArn },
          { EventType: 'viewer-response', FunctionARN: headersArn },
        ],
      },
      LambdaFunctionAssociations: { Quantity: 0 },
      SmoothStreaming: false,
      FieldLevelEncryptionId: '',
    },
    CacheBehaviors: { Quantity: 0 },
    CustomErrorResponses: { Quantity: 0 },
    Restrictions: { GeoRestriction: { RestrictionType: 'none', Quantity: 0 } },
    ViewerCertificate: {
      ACMCertificateArn: certArn,
      SSLSupportMethod: 'sni-only',
      MinimumProtocolVersion: 'TLSv1.2_2021',
      CloudFrontDefaultCertificate: false,
    },
    WebACLId: '',
  }
}

/** What differs between a live config and the one we want (only the fields that matter). */
export function distributionDrift(live, desired) {
  const out = []
  const aliases = live?.Aliases?.Items ?? []
  if (aliases.length !== 1 || aliases[0] !== CONSOLE_HOST) out.push(`aliases are ${JSON.stringify(aliases)}`)
  const origins = live?.Origins?.Items ?? []
  const o = origins.find((x) => x.Id === ORIGIN_ID)
  if (!o) out.push(`origin ${ORIGIN_ID} missing`)
  else {
    if (o.DomainName !== desired.Origins.Items[0].DomainName) out.push(`origin domain is ${o.DomainName}`)
    if (o.OriginPath !== `/${CONSOLE_PREFIX}`) out.push(`origin path is ${o.OriginPath}`)
    if (o.OriginAccessControlId !== OAC_ID) out.push(`origin OAC is ${o.OriginAccessControlId || 'none'}`)
  }
  if (origins.length !== 1) out.push(`${origins.length} origins (want 1)`)
  if ((live?.CustomErrorResponses?.Quantity ?? 0) !== 0) out.push('has CustomErrorResponses (they run before edge functions)')
  if ((live?.CacheBehaviors?.Quantity ?? 0) !== 0) out.push('has extra cache behaviours')
  const fa = live?.DefaultCacheBehavior?.FunctionAssociations?.Items ?? []
  for (const want of desired.DefaultCacheBehavior.FunctionAssociations.Items) {
    if (!fa.some((x) => x.EventType === want.EventType && x.FunctionARN === want.FunctionARN)) {
      out.push(`${want.EventType} function is not ${want.FunctionARN.split('/').pop()}`)
    }
  }
  if (live?.DefaultCacheBehavior?.ViewerProtocolPolicy !== 'redirect-to-https') out.push('viewer protocol is not redirect-to-https')
  if (live?.ViewerCertificate?.ACMCertificateArn !== desired.ViewerCertificate.ACMCertificateArn) out.push('certificate differs')
  if (live?.ViewerCertificate?.MinimumProtocolVersion !== 'TLSv1.2_2021') out.push('minimum TLS is not TLSv1.2_2021')
  if (live?.Enabled !== true) out.push('disabled')
  return out
}

/** Apply the fields we own onto a live config (keeps everything else, e.g. logging). */
export function reconcileDistributionConfig(live, desired) {
  return {
    ...live,
    Comment: desired.Comment,
    Enabled: true,
    Aliases: desired.Aliases,
    DefaultRootObject: desired.DefaultRootObject,
    Origins: desired.Origins,
    DefaultCacheBehavior: { ...live.DefaultCacheBehavior, ...desired.DefaultCacheBehavior },
    CacheBehaviors: desired.CacheBehaviors,
    CustomErrorResponses: desired.CustomErrorResponses,
    ViewerCertificate: desired.ViewerCertificate,
  }
}

/** Bucket policy with a statement for the console distribution on console/* (others kept). */
export function withConsoleBucketStatement(policy, distributionId) {
  const doc = policy ? structuredClone(policy) : { Version: '2012-10-17', Statement: [] }
  doc.Statement = (doc.Statement ?? []).filter((s) => s.Sid !== BUCKET_SID)
  doc.Statement.push({
    Sid: BUCKET_SID,
    Effect: 'Allow',
    Principal: { Service: 'cloudfront.amazonaws.com' },
    Action: 's3:GetObject',
    Resource: `arn:aws:s3:::${BUCKET}/${CONSOLE_PREFIX}/*`,
    Condition: { StringEquals: { 'AWS:SourceArn': distArn(distributionId) } },
  })
  return doc
}

/** Deploy-role policy with the three console statements (others kept). */
export function withDeployPermissions(doc, distributionId) {
  const out = structuredClone(doc)
  const ours = new Set([DEPLOY_SID_INVALIDATE, DEPLOY_SID_FUNCTIONS, DEPLOY_SID_FIND])
  out.Statement = (out.Statement ?? []).filter((s) => !ours.has(s.Sid))
  out.Statement.push(
    {
      Sid: DEPLOY_SID_INVALIDATE,
      Effect: 'Allow',
      Action: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation', 'cloudfront:ListInvalidations'],
      Resource: distArn(distributionId),
    },
    {
      Sid: DEPLOY_SID_FUNCTIONS,
      Effect: 'Allow',
      Action: [
        'cloudfront:DescribeFunction',
        'cloudfront:GetFunction',
        'cloudfront:UpdateFunction',
        'cloudfront:PublishFunction',
      ],
      Resource: [fnArn(ROUTER_FN), fnArn(HEADERS_FN)],
    },
    {
      // ListDistributions has no resource type; the deploy finds the console
      // distribution by its alias instead of keeping its id in a secret.
      Sid: DEPLOY_SID_FIND,
      Effect: 'Allow',
      Action: ['cloudfront:ListDistributions'],
      Resource: '*',
    },
  )
  return out
}

/** Statements compared without key order. */
export function sameStatements(a, b) {
  const norm = (d) => JSON.stringify((d?.Statement ?? []).map((s) => sortKeys(s)).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)))
  return norm(a) === norm(b)
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]))
  return v
}

/** Route 53 UPSERT batch: A and AAAA aliases to the distribution. */
export function dnsChangeBatch(distributionDomain) {
  return {
    Comment: `Console origin ${CONSOLE_HOST} (ADR 0091)`,
    Changes: ['A', 'AAAA'].map((Type) => ({
      Action: 'UPSERT',
      ResourceRecordSet: {
        Name: `${CONSOLE_HOST}.`,
        Type,
        AliasTarget: { HostedZoneId: CLOUDFRONT_ZONE_ID, DNSName: `${distributionDomain}.`, EvaluateTargetHealth: false },
      },
    })),
  }
}

// ── AWS plumbing ─────────────────────────────────────────────────────────────

let workDir = null
const work = () => (workDir ??= mkdtempSync(join(tmpdir(), 'mushi-console-origin-')))

function aws(args, { json = true } = {}) {
  const out = execFileSync('aws', [...args, ...(json ? ['--output', 'json'] : [])], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return json ? (out.trim() ? JSON.parse(out) : null) : out
}

function awsOrNull(args) {
  try {
    return aws(args)
  } catch {
    return null
  }
}

function tempFile(name, content) {
  const p = join(work(), name)
  writeFileSync(p, content)
  return p.replace(/\\/g, '/')
}

function findWildcardCert() {
  const list = aws(['acm', 'list-certificates', '--region', 'us-east-1', '--certificate-statuses', 'ISSUED'])
  const hit = (list.CertificateSummaryList ?? []).find((c) =>
    (c.SubjectAlternativeNameSummaries ?? [c.DomainName]).includes('*.kensaur.us'),
  )
  if (!hit) throw new Error('No ISSUED us-east-1 certificate covers *.kensaur.us')
  return hit.CertificateArn
}

function findDistribution() {
  const list = aws(['cloudfront', 'list-distributions'])
  const items = list?.DistributionList?.Items ?? []
  return items.find((d) => (d.Aliases?.Items ?? []).includes(CONSOLE_HOST)) ?? null
}

function functionState(name) {
  const d = awsOrNull(['cloudfront', 'describe-function', '--name', name, '--region', 'us-east-1'])
  if (!d) return { exists: false }
  const live = awsOrNull(['cloudfront', 'describe-function', '--name', name, '--stage', 'LIVE', '--region', 'us-east-1'])
  let liveCode = null
  if (live) {
    const p = join(work(), `${name}-live.js`)
    try {
      aws(['cloudfront', 'get-function', '--name', name, '--stage', 'LIVE', '--region', 'us-east-1', p], { json: false })
      liveCode = readFileSync(p, 'utf8')
    } catch {
      liveCode = null
    }
  }
  return { exists: true, etag: d.ETag, arn: d.FunctionSummary.FunctionMetadata.FunctionARN, liveCode }
}

function builtFunction(file) {
  return stripSource(readFileSync(join(__dirname, file), 'utf8'))
}

function publishFunction(name, comment, file) {
  const code = builtFunction(file)
  const codePath = tempFile(`${name}.js`, code)
  const config = tempFile(`${name}-config.json`, JSON.stringify({ Comment: comment, Runtime: 'cloudfront-js-2.0' }))
  const st = functionState(name)
  if (st.exists) {
    aws(['cloudfront', 'update-function', '--name', name, '--if-match', st.etag, '--function-config', `file://${config}`, '--function-code', `fileb://${codePath}`, '--region', 'us-east-1'])
  } else {
    aws(['cloudfront', 'create-function', '--name', name, '--function-config', `file://${config}`, '--function-code', `fileb://${codePath}`, '--region', 'us-east-1'])
  }
  const etag = aws(['cloudfront', 'describe-function', '--name', name, '--region', 'us-east-1']).ETag
  aws(['cloudfront', 'publish-function', '--name', name, '--if-match', etag, '--region', 'us-east-1'])
  return fnArn(name)
}

function deployPolicyDoc() {
  const p = aws(['iam', 'get-policy', '--policy-arn', DEPLOY_POLICY_ARN])
  const v = aws(['iam', 'get-policy-version', '--policy-arn', DEPLOY_POLICY_ARN, '--version-id', p.Policy.DefaultVersionId])
  const doc = v.PolicyVersion.Document
  return typeof doc === 'string' ? JSON.parse(decodeURIComponent(doc)) : doc
}

function bucketPolicy() {
  const r = awsOrNull(['s3api', 'get-bucket-policy', '--bucket', BUCKET])
  return r?.Policy ? JSON.parse(r.Policy) : null
}

function zoneId() {
  const r = aws(['route53', 'list-hosted-zones-by-name', '--dns-name', 'kensaur.us.', '--max-items', '1'])
  const z = (r.HostedZones ?? []).find((h) => h.Name === 'kensaur.us.')
  if (!z) throw new Error('Route 53 zone kensaur.us. not found')
  return z.Id.replace('/hostedzone/', '')
}

function dnsRecords(zone) {
  const r = aws(['route53', 'list-resource-record-sets', '--hosted-zone-id', zone, '--start-record-name', `${CONSOLE_HOST}.`, '--max-items', '4'])
  return (r.ResourceRecordSets ?? []).filter((s) => s.Name === `${CONSOLE_HOST}.`)
}

// ── Plan / apply ─────────────────────────────────────────────────────────────

function plan() {
  const steps = []
  const certArn = findWildcardCert()
  steps.push({ ok: true, what: `certificate ${certArn.split('/').pop()} covers *.kensaur.us` })

  const fnRows = [
    [ROUTER_FN, 'cloudfront-mushi-console-router.js'],
    [HEADERS_FN, 'cloudfront-mushi-console-headers.js'],
  ]
  for (const [name, file] of fnRows) {
    const st = functionState(name)
    if (!st.exists) steps.push({ ok: false, what: `CREATE + publish CloudFront Function ${name} from scripts/${file}` })
    else if (st.liveCode !== builtFunction(file)) steps.push({ ok: false, what: `UPDATE + publish ${name} (LIVE code differs from scripts/${file})` })
    else steps.push({ ok: true, what: `${name} LIVE matches scripts/${file}` })
  }

  const dist = findDistribution()
  const desired = desiredDistributionConfig({ certArn, routerArn: fnArn(ROUTER_FN), headersArn: fnArn(HEADERS_FN), callerReference: 'plan' })
  if (!dist) {
    steps.push({ ok: false, what: `CREATE distribution for ${CONSOLE_HOST}: origin s3://${BUCKET}/${CONSOLE_PREFIX} via OAC ${OAC_ID}, wildcard cert, router + headers functions, no CustomErrorResponses` })
  } else {
    const cfg = aws(['cloudfront', 'get-distribution-config', '--id', dist.Id]).DistributionConfig
    const drift = distributionDrift(cfg, desired)
    steps.push(drift.length ? { ok: false, what: `UPDATE distribution ${dist.Id}: ${drift.join('; ')}` } : { ok: true, what: `distribution ${dist.Id} (${dist.DomainName}) matches` })
  }
  const id = dist?.Id ?? '<new-distribution-id>'

  const bp = bucketPolicy()
  const wantBp = withConsoleBucketStatement(bp, id)
  steps.push(sameStatements(bp, wantBp) ? { ok: true, what: `bucket policy lets ${id} read ${CONSOLE_PREFIX}/*` } : { ok: false, what: `PUT bucket policy on ${BUCKET}: add ${BUCKET_SID} (s3:GetObject on ${CONSOLE_PREFIX}/* for ${id}); keep ${(bp?.Statement ?? []).length} existing statement(s)` })

  const dp = deployPolicyDoc()
  const wantDp = withDeployPermissions(dp, id)
  steps.push(sameStatements(dp, wantDp) ? { ok: true, what: 'deploy role can invalidate the console distribution and publish its functions' } : { ok: false, what: `NEW default version of ${DEPLOY_POLICY_ARN.split('/').pop()}: ${DEPLOY_SID_INVALIDATE}, ${DEPLOY_SID_FUNCTIONS}, ${DEPLOY_SID_FIND}` })

  const zone = zoneId()
  const recs = dnsRecords(zone)
  const target = dist ? `${dist.DomainName}.` : null
  for (const type of ['A', 'AAAA']) {
    const r = recs.find((x) => x.Type === type)
    if (target && r?.AliasTarget?.DNSName === target) steps.push({ ok: true, what: `${type} ${CONSOLE_HOST} → ${dist.DomainName}` })
    else steps.push({ ok: false, what: `UPSERT ${type} alias ${CONSOLE_HOST} → ${target ?? '<new distribution domain>'} in zone ${zone}` })
  }
  return { steps, certArn, dist, zone }
}

function apply() {
  const certArn = findWildcardCert()
  const routerArn = publishFunction(ROUTER_FN, 'mushi.kensaur.us: SPA rewrite + canonical host (ADR 0091)', 'cloudfront-mushi-console-router.js')
  const headersArn = publishFunction(HEADERS_FN, 'mushi.kensaur.us: CSP + security headers (ADR 0091)', 'cloudfront-mushi-console-headers.js')

  let dist = findDistribution()
  const desired = desiredDistributionConfig({ certArn, routerArn, headersArn, callerReference: `mushi-console-${Date.now()}` })
  if (!dist) {
    const created = aws(['cloudfront', 'create-distribution', '--distribution-config', `file://${tempFile('dist.json', JSON.stringify(desired))}`])
    dist = created.Distribution
    console.log(`created distribution ${dist.Id} (${dist.DomainName})`)
  } else {
    const got = aws(['cloudfront', 'get-distribution-config', '--id', dist.Id])
    if (distributionDrift(got.DistributionConfig, desired).length) {
      const next = reconcileDistributionConfig(got.DistributionConfig, desired)
      aws(['cloudfront', 'update-distribution', '--id', dist.Id, '--if-match', got.ETag, '--distribution-config', `file://${tempFile('dist-update.json', JSON.stringify(next))}`])
      console.log(`updated distribution ${dist.Id}`)
    }
  }

  const bp = bucketPolicy()
  const wantBp = withConsoleBucketStatement(bp, dist.Id)
  if (!sameStatements(bp, wantBp)) {
    aws(['s3api', 'put-bucket-policy', '--bucket', BUCKET, '--policy', `file://${tempFile('bucket-policy.json', JSON.stringify(wantBp))}`], { json: false })
    console.log(`bucket policy: added ${BUCKET_SID}`)
  }

  const dp = deployPolicyDoc()
  const wantDp = withDeployPermissions(dp, dist.Id)
  if (!sameStatements(dp, wantDp)) {
    const versions = aws(['iam', 'list-policy-versions', '--policy-arn', DEPLOY_POLICY_ARN]).Versions
    if (versions.length >= 5) {
      const oldest = versions.filter((v) => !v.IsDefaultVersion).sort((a, b) => (a.CreateDate < b.CreateDate ? -1 : 1))[0]
      aws(['iam', 'delete-policy-version', '--policy-arn', DEPLOY_POLICY_ARN, '--version-id', oldest.VersionId], { json: false })
      console.log(`deploy policy: deleted oldest non-default version ${oldest.VersionId} (5-version limit)`)
    }
    aws(['iam', 'create-policy-version', '--policy-arn', DEPLOY_POLICY_ARN, '--set-as-default', '--policy-document', `file://${tempFile('deploy-policy.json', JSON.stringify(wantDp))}`])
    console.log('deploy policy: new default version with the console statements')
  }

  const zone = zoneId()
  aws(['route53', 'change-resource-record-sets', '--hosted-zone-id', zone, '--change-batch', `file://${tempFile('dns.json', JSON.stringify(dnsChangeBatch(dist.DomainName)))}`])
  console.log(`dns: UPSERT A/AAAA ${CONSOLE_HOST} → ${dist.DomainName}`)
  console.log('waiting for the distribution to deploy…')
  aws(['cloudfront', 'wait', 'distribution-deployed', '--id', dist.Id], { json: false })
}

// ── Live verification ────────────────────────────────────────────────────────

async function verify() {
  const results = []
  const check = async (name, fn) => {
    try {
      const info = await fn()
      results.push({ ok: true, name, info })
    } catch (e) {
      results.push({ ok: false, name, info: e.message })
    }
  }
  const get = (url, init) => fetch(url, { redirect: 'manual', ...init })

  await check(`https://${CONSOLE_HOST}/ serves the console`, async () => {
    const r = await get(`https://${CONSOLE_HOST}/`)
    const body = await r.text()
    if (r.status !== 200 || !/<div id="root">/.test(body)) throw new Error(`status ${r.status}`)
    return 'index.html'
  })
  await check('a deep route rewrites to the shell', async () => {
    const r = await get(`https://${CONSOLE_HOST}/reports/never-seen-${Date.now()}`)
    if (r.status !== 200) throw new Error(`status ${r.status}`)
    return '200'
  })
  await check('a missing asset stays an error', async () => {
    const r = await get(`https://${CONSOLE_HOST}/assets/never-seen-${Date.now()}.js`)
    if (r.status === 200) throw new Error('200 for a missing asset')
    return String(r.status)
  })
  await check('security headers', async () => {
    const r = await get(`https://${CONSOLE_HOST}/`)
    const csp = r.headers.get('content-security-policy') ?? ''
    const need = ["script-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]
    const missing = need.filter((n) => !csp.includes(n))
    if (missing.length || r.headers.get('x-frame-options') !== 'DENY' || !r.headers.get('strict-transport-security')) {
      throw new Error(`missing: ${missing.join(', ') || 'XFO/HSTS'}`)
    }
    return 'CSP, XFO DENY, HSTS'
  })
  await check(`https://${CONSOLE_HOST}/version.json`, async () => {
    const r = await get(`https://${CONSOLE_HOST}/version.json`)
    if (r.status !== 200) throw new Error(`status ${r.status}`)
    return (await r.json()).version
  })
  await check('old path serves the clear-and-forward page', async () => {
    const r = await get('https://kensaur.us/mushi-mushi/admin/reports')
    const body = await r.text()
    if (r.status !== 200 || !body.includes('legacy-redirect.js')) throw new Error(`status ${r.status}, legacy page not found`)
    return 'legacy page'
  })
  await check('old service worker is the kill switch', async () => {
    const r = await get('https://kensaur.us/mushi-mushi/admin/sw.js')
    const body = await r.text()
    if (!/skipWaiting/.test(body) || !/unregister/.test(body)) throw new Error('old sw.js still the app worker')
    return 'kill switch'
  })
  const preflight = (origin) =>
    get(`${API_URL}/v1/admin/projects`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
    })
  await check('API allows the console origin', async () => {
    const r = await preflight(`https://${CONSOLE_HOST}`)
    if (r.headers.get('access-control-allow-origin') !== `https://${CONSOLE_HOST}`) throw new Error('no ACAO for the console origin')
    return 'ACAO set'
  })
  await check('API refuses kensaur.us and localhost on console routes', async () => {
    for (const origin of ['https://kensaur.us', 'http://localhost:6464']) {
      const r = await preflight(origin)
      if (r.headers.get('access-control-allow-origin')) throw new Error(`ACAO for ${origin}`)
    }
    return 'no ACAO'
  })
  return results
}

// ── CLI ──────────────────────────────────────────────────────────────────────

async function main() {
  const args = new Set(process.argv.slice(2))
  if (args.has('--verify')) {
    const res = await verify()
    for (const r of res) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.info ? `  (${r.info})` : ''}`)
    process.exit(res.every((r) => r.ok) ? 0 : 1)
  }
  if (args.has('--apply')) apply()
  const { steps } = plan()
  console.log(args.has('--apply') ? 'State after apply:' : 'Plan (read-only; run with --apply to make the changes):')
  for (const s of steps) console.log(`${s.ok ? '  ok    ' : '  TODO  '}${s.what}`)
  const todo = steps.filter((s) => !s.ok).length
  console.log(todo ? `${todo} change(s) needed.` : 'Nothing to do.')
  process.exit(args.has('--apply') && todo ? 1 : 0)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.stderr?.toString?.() || e.message)
    process.exit(1)
  })
}
