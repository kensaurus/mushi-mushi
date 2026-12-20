# @mushi-mushi/verify

> **The bug button for apps built with AI.**

Internal package, not published to npm. It checks a fix before anyone trusts
it: it replays the bug report's steps in a Playwright browser against the fix's
preview deployment, compares a screenshot with the baseline, and records the
result for Mushi Mushi.

## How It Works

1. Loads the original bug report from Supabase (including reproduction steps)
2. Launches a Playwright browser against the deployed fix branch
3. Executes reproduction steps (navigate, click, type)
4. Takes a screenshot and compares against the baseline using pixelmatch
5. Records pass/fail result back to Supabase

## Usage

```bash
# Run via the verify script
cd packages/verify
pnpm verify
```

Or programmatically:

```ts
import { verifyFix } from '@mushi-mushi/verify'

const result = await verifyFix({
  reportId: 'rep_xxx',
  fixAttemptId: 'fa_xxx', // optional: links the run to a fix_attempts row
  deploymentUrl: 'https://preview-branch.your-app.com',
  supabaseUrl: process.env.SUPABASE_URL!,
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
  // Optional: override reproduction_steps with attach-time steps.
  steps: [
    'navigate /checkout',
    { action: 'click', target: 'Pay now' },
    'assert "Order confirmed" is visible',
  ],
})
```

### Attach-time steps

By default `verifyFix` replays `reports.reproduction_steps`. Pass `steps`
to override them at call-time, for example when an agent attaches a custom
regression probe alongside its fix PR. Strings are run through the same
natural-language parser as repro steps; structured `{ action, target?, value? }`
descriptors skip parsing and dispatch directly.

### What a step may open

A run replays at most 30 steps, and a step longer than 300 characters is not
parsed (it only waits a second): report text is not trusted to be short.


A step opens pages on the deployment only: a path (`go to /cart`), or a full
address on the deployment or on the app the report came from, which opens the
same page on the deployment. Any other address is marked `skipped` with the
reason, and counts as neither passed nor failed; when every step was skipped
the run ends as `error`, because nothing was checked. The stored screenshot is read
only from the project's own Supabase storage.

### Attempt correlation

Pass `fixAttemptId` to link this verification to the `fix_attempts` row
that produced the PR. The result is mirrored into
`fix_attempts.verify_steps` (JSONB) so the judge and admin console can
answer "did attempt X actually pass verification?" without a fragile
time-based join. See migration `20260422120000_verify_steps_correlation.sql`
for the schema.

## CI Integration

The [verify-fix workflow](../../.github/workflows/verify-fix.yml) runs this automatically on deployment status events.

## License

[AGPLv3](../server/LICENSE), copyleft. Part of the open-core server (self-host and fork freely; modified SaaS publishes changes or takes a [commercial license](../../docs/legal/COMMERCIAL-LICENSE.md)).
