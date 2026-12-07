// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/core/src/console-events.ts
 * PURPOSE: Product-analytics events only Mushi's own console emits. They are kept out of the SDK
 *          entry (`src/index.ts` never imports this file), so an app that installs the SDK does
 *          not carry the console's vocabulary. Import from `@mushi-mushi/core/console-events`.
 *
 * Same entry shape as MUSHI_EVENTS in analytics-taxonomy.ts, one entry per line: the generator
 * (scripts/gen-analytics-taxonomy.mjs) parses this block line by line and merges it into the edge
 * functions' mirror, so the ingest route accepts these events like any taxonomy event.
 *
 * Other console-only events still live in MUSHI_EVENTS; moving them here is planned.
 */

export const CONSOLE_EVENTS = {
  // ADR 0128: the starting point a person picked. goal is one of web, pr_check, mobile, agent,
  // self_host, explore; from is first_run, home or settings; suggested says the prefill was kept.
  starting_point_chosen: { surface: 'console', required: ['goal', 'from', 'suggested'] },
} as const;

export type ConsoleEventName = keyof typeof CONSOLE_EVENTS;
