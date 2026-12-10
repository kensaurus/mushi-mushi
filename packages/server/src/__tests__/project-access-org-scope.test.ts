/**
 * FILE: packages/server/src/__tests__/project-access-org-scope.test.ts
 * PURPOSE: Contract tests for org-scoped project enumeration helpers.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SHARED_ROOT = resolve(__dirname, '../../supabase/functions');

function read(relative: string): string {
  return readFileSync(resolve(SHARED_ROOT, relative), 'utf8');
}

describe('accessibleProjectIdsInOrganization', () => {
  const projectAccess = read('_shared/project-access.ts');
  const shared = read('api/shared.ts');

  // Review r5 (2026-12-10): the helper no longer answers `[]` to someone who is not on the team;
  // it answers their own apps there, never more than accessibleProjectIds. The behaviour (exactly
  // the given app, nothing for another team, a member's list unchanged) is proved on a fake
  // database in project-viewer-team-scope.test.ts.
  it('exports the org-scoped helper as a narrowing of accessibleProjectIds', () => {
    expect(projectAccess).toContain('export async function accessibleProjectIdsInOrganization');
    expect(projectAccess).toContain('const all = await accessibleProjectIds(db, userId, opts)');
    expect(projectAccess).toContain(".eq('organization_id', organizationId)");
    expect(projectAccess).toContain(".in('id', all)");
  });

  it('enumerateAccessibleProjectIds honours org header but not project header', () => {
    expect(shared).toContain('Never** honours `X-Mushi-Project-Id`');
    expect(shared).toContain('Optionally** honours `X-Mushi-Org-Id`');
    expect(shared).toContain('_accessibleProjectIdsInOrganization(db, userId, requestedOrg)');
    expect(shared).toContain('requestedOrganizationId(c)');
    expect(shared).toContain('export async function resolveAccessibleOrg');
    expect(shared).toContain('export async function assertTargetProjectAccess');
    expect(shared).toContain('export async function intersectOrgAndProjectScope');
  });
});
