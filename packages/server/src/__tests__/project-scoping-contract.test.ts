/**
 * FILE: packages/server/src/__tests__/project-scoping-contract.test.ts
 * PURPOSE: Source-level guard for the admin multi-project contract. Routes
 *          that back ProjectSwitcher-aware admin pages must use
 *          `resolveOwnedProject(...)` instead of silently selecting the first
 *          owned project with `.eq('owner_id', userId).limit(1).single()`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const API_ROOT = resolve(__dirname, '../../supabase/functions/api');

function readApiFile(relative: string): string {
  return readFileSync(resolve(API_ROOT, relative), 'utf8');
}

describe('admin project scoping contract', () => {
  // settings-research.ts was split on 2026-12-14 (AI keys and Research moved out); read every part.
  const settingsResearch = [
    'routes/settings-research.ts',
    'routes/byok-key-guards.ts',
    'routes/byok-keys.ts',
    'routes/research.ts',
  ]
    .map(readApiFile)
    .join('\n');
  // The former enterprise-integrations.ts god-file was split (Jun 2026) into
  // cohesive sibling modules; read them all so the scoping guard still covers
  // every handler that used to live in the monolith.
  const enterpriseIntegrations = [
    'routes/sso-audit.ts',
    'routes/fine-tuning.ts',
    'routes/integrations.ts',
    'routes/plugins-marketplace.ts',
    'routes/intelligence-synthetic.ts',
    'routes/health.ts',
  ]
    .map(readApiFile)
    .join('\n');
  const askMushi = readApiFile('routes/ask-mushi.ts');
  const scopedSources = [settingsResearch, enterpriseIntegrations].join('\n');

  it('uses the shared owned-project resolver on scoped admin route modules', () => {
    expect(scopedSources).toContain('resolveOwnedProject(c, db, userId');
  });

  it('does not fall back to first owned project in scoped admin route modules', () => {
    expect(scopedSources).not.toMatch(
      /\.eq\('owner_id', userId\)[\s\S]{0,120}\.limit\(1\)[\s\S]{0,80}\.single\(\)/,
    );
  });

  it('Ask Mushi has one message handler and no legacy assist route', () => {
    expect(askMushi).not.toContain("app.post('/v1/admin/assist'");
    expect(askMushi).toContain("app.post('/v1/admin/ask-mushi/messages', jwtAuth, (c) => handleAskMushiMessage(c))");
    expect(askMushi).not.toContain("functionName: 'assist'");
  });
});
