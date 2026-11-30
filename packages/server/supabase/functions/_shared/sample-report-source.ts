/**
 * FILE: packages/server/supabase/functions/_shared/sample-report-source.ts
 * PURPOSE: The custom_metadata.source of the labelled sample bug a new project
 *          starts with (sample-report.ts). Its own module so pure code such as
 *          bug-state.ts can recognise the sample without loading the fixtures.
 */

/** custom_metadata.source of the sample bug. */
export const SAMPLE_REPORT_METADATA_SOURCE = 'mushi_sample'
