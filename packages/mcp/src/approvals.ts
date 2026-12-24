/**
 * FILE: packages/mcp/src/approvals.ts
 * PURPOSE: merge_fix and dispatch_fix from an API key wait for a person's OK
 *          (Mushi API, ADR 0088). The API answers 409 APPROVAL_REQUIRED with
 *          the approval and its console link; this turns that into a normal
 *          tool result (nothing ran, the agent did nothing wrong) that tells
 *          the agent to hand the link to the user and check with get_approval.
 *
 * The stdio server cannot confirm on a person's behalf: only the hosted MCP
 * server holds the secret that signs an in-client confirmation. Same wording
 * as the hosted copy (packages/server/supabase/functions/mcp/person-gate.ts).
 */

import { z } from 'zod';

export interface ApprovalSummary {
  id: string;
  kind?: string;
  status?: string;
  summary?: string;
  url?: string;
  expiresAt?: string;
}

/** The approval in a 409 APPROVAL_REQUIRED body's `data`, or null. */
export function approvalFromErrorData(data: unknown): ApprovalSummary | null {
  const a = (data as { approval?: unknown } | null | undefined)?.approval;
  if (!a || typeof a !== 'object') return null;
  const v = a as Record<string, unknown>;
  if (typeof v.id !== 'string' || !v.id) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : undefined);
  return {
    id: v.id,
    kind: str(v.kind),
    status: str(v.status),
    summary: str(v.summary),
    url: str(v.url),
    expiresAt: str(v.expiresAt),
  };
}

/** The tool result data for a request that waits for a person. */
export function approvalRequiredData(
  tool: 'merge_fix' | 'dispatch_fix',
  approval: ApprovalSummary,
): { status: 'approval_required'; approval: ApprovalSummary; message: string } {
  const what = tool === 'merge_fix' ? 'merge this pull request' : 'start this fix agent';
  return {
    status: 'approval_required',
    approval,
    message:
      `Waiting for a person's OK. Mushi Mushi will ${what} only after someone on the project approves it` +
      (approval.url ? ` at ${approval.url}` : ' in the Mushi Mushi console (Waiting for your OK)') +
      `. Nothing has run yet. Tell the user, then check it with get_approval (approvalId "${approval.id}").`,
  };
}

/** Output-schema fields merge_fix / dispatch_fix add for a request that waits. */
export const approvalOutputFields = {
  status: z
    .string()
    .optional()
    .describe('"approval_required" while a person has not approved yet; otherwise the job or merge state'),
  approval: z
    .object({
      id: z.string(),
      kind: z.string().optional(),
      status: z.string().optional(),
      summary: z.string().optional(),
      url: z.string().optional().describe('Console page where a person approves it'),
      expiresAt: z.string().optional(),
    })
    .optional()
    .describe('Present when status is "approval_required": what waits and where a person approves it'),
  message: z.string().optional().describe('What happened, in one or two sentences'),
};
