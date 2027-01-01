/**
 * FILE: packages/server/supabase/functions/api/project-delete.ts
 * PURPOSE: Delete one project for good: its audit row, billing anchors, public page, training files
 *          and stored files, then the row. The one path for DELETE /v1/admin/projects/:id and for
 *          closing an account. The caller has already checked access and the typed confirmation.
 *          Returns the Response to send when something stops it; the project is then still there,
 *          and the same call again finishes the job.
 */
import type { Context } from 'npm:hono@4';
import { requireAudit } from '../_shared/audit-required.ts';
import type { getServiceClient } from '../_shared/db.ts';
import { HOLD_UNREADABLE, legalHoldFor } from '../_shared/legal-hold.ts';
import { log } from '../_shared/logger.ts';
import { errorForLog } from '../_shared/log-error.ts';
import { moveBillingAnchors } from '../_shared/org-billing.ts';
import { deleteProjectFiles } from '../_shared/project-files.ts';
import { readPublicPageStoreConfig, regeneratePublicSitemap, removeProjectPublicPage } from '../_shared/public-page-store.ts';
import { dbError } from './shared.ts';

declare const Deno: { env: { get(name: string): string | undefined } };

export interface DeletableProject {
  id: string;
  slug: string;
  name: string;
  organization_id: string | null;
}

export async function deleteProjectCompletely(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  project: DeletableProject,
): Promise<Response | { trainingFilesLeft: number }> {
  const projectId = project.id;
  const userId = c.get('userId') as string;

  // A legal hold keeps the app and its files. Before anything else: the files go before the row, so
  // a refusal at the row would come too late. A hold that cannot be read also refuses, and says so.
  const hold = await legalHoldFor(db, projectId);
  if (hold.held && hold.unreadable) return c.json({ ok: false, error: HOLD_UNREADABLE }, 503);
  if (hold.held) {
    return c.json({ ok: false, error: { code: 'LEGAL_HOLD', message: 'This app is on legal hold, so it cannot be deleted. End the hold under Compliance first. Nothing was deleted.' } }, 409);
  }

  // Audit first (ADR 0090): nothing is removed without its record.
  const refused = await requireAudit(c, db, {
    projectId,
    actorId: userId,
    action: 'project.deleted',
    resourceType: 'project',
    resourceId: projectId,
    metadata: { slug: project.slug, name: project.name, organization_id: project.organization_id },
    email: (c.get('userEmail') as string | undefined) ?? null,
  });
  if (refused) return refused;

  // The team's plan names the app it was bought from, and its billing rows
  // cascade with that app. Move them to another app in the team first; the
  // team's last app cannot go while the team still pays (cancel first).
  if (project.organization_id) {
    let anchors: Awaited<ReturnType<typeof moveBillingAnchors>>;
    try {
      anchors = await moveBillingAnchors(db, project.organization_id, projectId);
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) });
    }
    if (anchors === 'last_app_pays') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'LAST_APP_HAS_PLAN',
            message: "This is the last app in a team with a paid plan. Cancel the plan under Billing → Manage first, then delete the app.",
          },
        },
        409,
      );
    }
  }

  // A published diagram page lives in S3, outside the cascade: remove it
  // while the publication row still names it. If that fails, stop: deleting
  // the project would drop the only record of a page that stays public.
  const pageRemoval = await removeProjectPublicPage(
    db,
    projectId,
    readPublicPageStoreConfig((name) => Deno.env.get(name)),
    (err) => log.error('project delete: public diagram page removal failed', { project_id: projectId, error: errorForLog(err) }),
  );
  if (pageRemoval === 'failed') {
    return c.json(
      {
        ok: false,
        error: {
          code: 'PUBLIC_PAGE_REMOVAL_FAILED',
          message: "Could not remove this project's public diagram page. Try again in a minute, or unpublish it first.",
        },
      },
      503,
    );
  }

  // Stored files (screenshots, replays, voice audio, captures, thumbnails,
  // release kits, fine-tune exports) are outside the cascade: delete them
  // first, and stop if any fails so a retry can finish.
  const { deleteProjectTrainingFiles } = await import('../_shared/fine-tune-files.ts');
  const training = await deleteProjectTrainingFiles(db, projectId);
  if (training.status === 'retry') {
    return c.json(
      { ok: false, error: { code: 'FILE_REMOVAL_FAILED', message: 'OpenAI could not delete a fine-tune training file of this app just now. The app is still here. Try again in a minute.' } },
      503,
    );
  }
  const stored = await deleteProjectFiles(db, projectId);
  if (stored.status !== 'done') {
    log.error('project delete: stored files not all deleted', { project_id: projectId, status: stored.status, deleted: stored.deleted, error: stored.error == null ? stored.error : errorForLog(stored.error) });
    return c.json(
      {
        ok: false,
        error:
          stored.status === 'unfinished'
            ? { code: 'FILE_REMOVAL_UNFINISHED', message: `Deleted ${stored.deleted} stored files so far, and there are more. The app is still here. Delete it again to finish.` }
            : { code: 'FILE_REMOVAL_FAILED', message: 'Could not delete all of this app\'s stored files. The app is still here. Try again in a minute.' },
      },
      503,
    );
  }

  const { error: deleteErr } = await db.from('projects').delete().eq('id', projectId);
  // The database refuses an app on legal hold, also one set while the files were going.
  if (deleteErr?.message?.includes('LEGAL_HOLD')) {
    return c.json({ ok: false, error: { code: 'LEGAL_HOLD', message: 'This app is on legal hold, so it cannot be deleted. End the hold first.' } }, 409);
  }
  if (deleteErr) return dbError(c, deleteErr);

  // An upload that was under way can land after the first pass.
  const late = await deleteProjectFiles(db, projectId, 15_000);
  if (late.status !== 'done') log.error('project delete: files that arrived late are still stored', { project_id: projectId, status: late.status, error: late.error == null ? late.error : errorForLog(late.error) });

  // The cascade dropped the publication row; drop its URL from the /r/
  // sitemap too. Best-effort: a failure leaves one dead URL until the next
  // publish or unpublish rewrites the file.
  if (pageRemoval === 'deleted') {
    await regeneratePublicSitemap(
      db,
      readPublicPageStoreConfig((name) => Deno.env.get(name)),
      (err) => log.warn('project delete: /r/ sitemap regeneration failed', { project_id: projectId, error: errorForLog(err) }),
    );
  }

  // Sentry breadcrumb-style log. Real monitoring hook: filter by
  // `category:project.deleted` to spot accidental mass-deletions.
  try {
    log.info('project.deleted', {
      project_id: project.id,
      project_slug: project.slug,
      project_name: project.name,
      organization_id: project.organization_id,
      deleted_by: userId,
    });
  } catch {
    // Logger failures must never block the delete from succeeding.
  }

  return { trainingFilesLeft: training.left };
}
