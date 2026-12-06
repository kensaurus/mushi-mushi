/**
 * The hosted MCP reads a report by id once more, with the project the api
 * named, when the request named another project the caller can reach
 * (REPORT_IN_OTHER_PROJECT, api/shared.ts reportNotFoundResponse).
 */
import { describe, expect, it } from 'vitest'
import { reportReadRetryProject } from '../../supabase/functions/mcp/report-shapes.ts'

const OTHER = '1000000b-0000-4000-8000-000000000000'
const ASKED = '1000000a-0000-4000-8000-000000000000'

describe('reportReadRetryProject', () => {
  it('asks again with the project the api named', () => {
    expect(reportReadRetryProject({ code: 'REPORT_IN_OTHER_PROJECT', projectId: OTHER }, { askedProjectId: ASKED })).toBe(OTHER)
  })

  it('never asks again for any other error, a missing or malformed project, or the same project', () => {
    expect(reportReadRetryProject({ code: 'NOT_FOUND' }, { askedProjectId: ASKED })).toBeNull()
    expect(reportReadRetryProject({ code: 'REPORT_IN_OTHER_PROJECT' }, { askedProjectId: ASKED })).toBeNull()
    expect(reportReadRetryProject({ code: 'REPORT_IN_OTHER_PROJECT', projectId: 'not-a-uuid' }, {})).toBeNull()
    expect(reportReadRetryProject({ code: 'REPORT_IN_OTHER_PROJECT', projectId: ASKED }, { askedProjectId: ASKED })).toBeNull()
    expect(reportReadRetryProject(undefined, {})).toBeNull()
  })

  it('a connection pinned with ?project= keeps its pin', () => {
    expect(reportReadRetryProject({ code: 'REPORT_IN_OTHER_PROJECT', projectId: OTHER }, { pinnedProjectId: ASKED })).toBeNull()
  })
})
