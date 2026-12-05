/**
 * Pipeline closed loop on the live console: SDK ingest → the report opens in
 * the console → closing it lands.
 *
 * Runs as the e2e writer against its one project (writer.ts guards both the
 * account and the SDK key before anything is written), and closes what it
 * created, so the writer project's open list stays as it was. The QA account
 * never writes. The fix dispatch / merge half of the loop spends agent credit
 * and needs a connected repo; it stays a manual check.
 */
import { test, expect } from './fixtures'
import { ADMIN_URL, CORS_HEADERS } from './admin-polish.helpers'
import {
  WRITER_PROJECT_ID,
  closeReport,
  ingestReport,
  readReport,
  writerSession,
  writerSkipReason,
  writerStorage,
} from './writer'

const MARKER = `e2e-closed-loop ${Date.now()}`

test.describe.configure({ mode: 'serial' })

test.describe('Pipeline closed loop (writer project)', () => {
  test.skip(!!writerSkipReason(), writerSkipReason() ?? '')

  let reportId: string | null = null

  test.afterAll(async ({ request }) => {
    if (reportId) await closeReport(request, reportId)
  })

  test('ingest returns a report the writer can read', async ({ request }) => {
    reportId = await ingestReport(request, {
      description: `${MARKER}: the save button does nothing (e2e closed loop)`,
      marker: MARKER,
    })
    const row = await readReport(request, reportId)
    expect(row?.project_id).toBe(WRITER_PROJECT_ID)
    expect(row?.status).toMatch(/^(new|pending|submitted|queued|classified|grouped|triaged)$/)
  })

  test('the report opens in the console', async ({ page, request }) => {
    test.skip(!reportId, 'ingest must succeed first')
    const { key, value } = writerStorage(await writerSession(request))
    await page.addInitScript(
      ({ k, v, p }) => {
        window.localStorage.setItem(k, v)
        window.localStorage.setItem('mushi:active_project_id', p)
      },
      { k: key, v: value, p: WRITER_PROJECT_ID },
    )
    // Opening a report writes a "who is viewing" heartbeat (lib/reportPresence.ts) as soon as
    // the project resolves; whether it lands before the text check is timing. fixtures.ts
    // blocks every unstubbed write, so answer it here.
    await page.route(/\/rest\/v1\/report_presence/, (route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fallback()
      return route.fulfill({
        status: req.method() === 'OPTIONS' ? 204 : 201,
        headers: {
          ...CORS_HEADERS,
          'access-control-allow-headers':
            req.headers()['access-control-request-headers'] ?? CORS_HEADERS['access-control-allow-headers'],
        },
        body: '',
      })
    })
    await page.goto(`${ADMIN_URL}/reports/${reportId}?project=${WRITER_PROJECT_ID}`, {
      waitUntil: 'domcontentloaded',
    })
    await expect(page.locator('body')).toContainText(MARKER, { timeout: 20_000 })
    await expect(page.getByText(/Report not found/i)).toHaveCount(0)
  })

  test('closing it lands (dismissed, false alarm)', async ({ request }) => {
    test.skip(!reportId, 'ingest must succeed first')
    await closeReport(request, reportId!)
    const row = await readReport(request, reportId!)
    expect(row?.status).toBe('dismissed')
    expect(row?.closed_reason).toBe('false_alarm')
    reportId = null
  })
})
