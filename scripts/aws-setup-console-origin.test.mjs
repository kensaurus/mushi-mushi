/**
 * FILE: scripts/aws-setup-console-origin.test.mjs
 * PURPOSE: The pure builders behind scripts/aws-setup-console-origin.mjs
 *          (ADR 0091): what the console's own distribution, bucket policy,
 *          deploy permissions and DNS records must look like.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BUCKET_SID,
  CONSOLE_HOST,
  desiredDistributionConfig,
  distributionDrift,
  dnsChangeBatch,
  reconcileDistributionConfig,
  sameStatements,
  withConsoleBucketStatement,
  withDeployPermissions,
} from './aws-setup-console-origin.mjs'

const CERT = 'arn:aws:acm:us-east-1:590715976857:certificate/wild'
const ROUTER = 'arn:aws:cloudfront::590715976857:function/mushi-console-router'
const HEADERS = 'arn:aws:cloudfront::590715976857:function/mushi-console-headers'
const desired = desiredDistributionConfig({ certArn: CERT, routerArn: ROUTER, headersArn: HEADERS, callerReference: 'x' })

describe('console distribution', () => {
  it('serves only mushi.kensaur.us, over HTTPS, from console/ through the OAC', () => {
    assert.deepEqual(desired.Aliases.Items, ['mushi.kensaur.us'])
    assert.equal(desired.DefaultCacheBehavior.ViewerProtocolPolicy, 'redirect-to-https')
    assert.equal(desired.ViewerCertificate.MinimumProtocolVersion, 'TLSv1.2_2021')
    const o = desired.Origins.Items[0]
    assert.equal(o.OriginPath, '/console')
    assert.equal(o.OriginAccessControlId, 'E3GKBAWUSWI1UA')
    assert.equal(o.S3OriginConfig.OriginAccessIdentity, '')
  })

  it('routes with functions, never with CustomErrorResponses', () => {
    assert.equal(desired.CustomErrorResponses.Quantity, 0)
    const fa = desired.DefaultCacheBehavior.FunctionAssociations.Items
    assert.deepEqual(fa.map((f) => f.EventType), ['viewer-request', 'viewer-response'])
    assert.deepEqual(desired.DefaultCacheBehavior.AllowedMethods.Items, ['GET', 'HEAD'])
  })

  it('reports no drift for the desired config, and names each difference otherwise', () => {
    assert.deepEqual(distributionDrift(desired, desired), [])
    const bad = structuredClone(desired)
    bad.CustomErrorResponses = { Quantity: 1, Items: [{ ErrorCode: 404 }] }
    bad.Aliases = { Quantity: 2, Items: ['mushi.kensaur.us', 'kensaur.us'] }
    bad.DefaultCacheBehavior.FunctionAssociations = { Quantity: 0, Items: [] }
    const drift = distributionDrift(bad, desired).join(' | ')
    assert.match(drift, /CustomErrorResponses/)
    assert.match(drift, /aliases/)
    assert.match(drift, /viewer-request function/)
    assert.deepEqual(distributionDrift(reconcileDistributionConfig(bad, desired), desired), [])
  })

  it('reconcile keeps fields it does not own (e.g. logging)', () => {
    const live = { ...structuredClone(desired), Logging: { Enabled: true, Bucket: 'b' } }
    assert.deepEqual(reconcileDistributionConfig(live, desired).Logging, { Enabled: true, Bucket: 'b' })
  })
})

describe('bucket policy', () => {
  const existing = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'AllowCloudFrontOAC',
        Effect: 'Allow',
        Principal: { Service: 'cloudfront.amazonaws.com' },
        Action: 's3:GetObject',
        Resource: 'arn:aws:s3:::kensaur.us-mushi-mushi/*',
        Condition: { StringEquals: { 'AWS:SourceArn': 'arn:aws:cloudfront::590715976857:distribution/E246VQ1C9QYZVB' } },
      },
    ],
  }

  it('adds one statement for the console distribution on console/* and keeps the rest', () => {
    const next = withConsoleBucketStatement(existing, 'ENEW')
    assert.equal(next.Statement.length, 2)
    assert.deepEqual(next.Statement[0], existing.Statement[0])
    const ours = next.Statement.find((s) => s.Sid === BUCKET_SID)
    assert.equal(ours.Resource, 'arn:aws:s3:::kensaur.us-mushi-mushi/console/*')
    assert.equal(ours.Condition.StringEquals['AWS:SourceArn'], 'arn:aws:cloudfront::590715976857:distribution/ENEW')
    assert.equal(JSON.stringify(next).includes('"Principal":"*"'), false)
  })

  it('is idempotent', () => {
    const once = withConsoleBucketStatement(existing, 'ENEW')
    assert.ok(sameStatements(once, withConsoleBucketStatement(once, 'ENEW')))
    assert.ok(!sameStatements(existing, once))
  })
})

describe('deploy permissions', () => {
  const base = { Version: '2012-10-17', Statement: [{ Sid: 'Keep', Effect: 'Allow', Action: 's3:GetObject', Resource: '*' }] }

  it('lets the deploy invalidate only the console distribution and publish only its functions', () => {
    const next = withDeployPermissions(base, 'ENEW')
    assert.ok(next.Statement.some((s) => s.Sid === 'Keep'))
    const inv = next.Statement.find((s) => s.Sid === 'InvalidateConsoleOrigin')
    assert.equal(inv.Resource, 'arn:aws:cloudfront::590715976857:distribution/ENEW')
    const fns = next.Statement.find((s) => s.Sid === 'ConsoleOriginFunctionCode')
    assert.deepEqual(fns.Resource, [ROUTER, HEADERS])
    assert.ok(!fns.Action.includes('cloudfront:UpdateDistribution'))
    assert.ok(sameStatements(next, withDeployPermissions(next, 'ENEW')))
  })
})

describe('dns', () => {
  it('upserts A and AAAA aliases to the distribution', () => {
    const batch = dnsChangeBatch('d123.cloudfront.net')
    assert.deepEqual(batch.Changes.map((c) => c.ResourceRecordSet.Type), ['A', 'AAAA'])
    for (const c of batch.Changes) {
      assert.equal(c.Action, 'UPSERT')
      assert.equal(c.ResourceRecordSet.Name, `${CONSOLE_HOST}.`)
      assert.equal(c.ResourceRecordSet.AliasTarget.DNSName, 'd123.cloudfront.net.')
      assert.equal(c.ResourceRecordSet.AliasTarget.HostedZoneId, 'Z2FDTNDATAQYW2')
    }
  })
})
