-- Spam & abuse: "This is me" (console live walk 2026-12-01).
-- The owner's own script ("48 reporter tokens from one scripted client
-- (node)") was flagged multi-account and lit the console's red dot. Unflag
-- only reset the token baseline, so the script's next few tokens flagged it
-- again. trusted_at marks a device the owner says is their own: the checks in
-- _shared/anti-gaming.ts never flag it again (POST
-- /v1/admin/anti-gaming/devices/:id/trust sets or clears it).
-- reporter_devices keeps its existing RLS; these columns add no new access.
alter table public.reporter_devices
  add column if not exists trusted_at timestamptz,
  add column if not exists trusted_by uuid references auth.users(id) on delete set null;

comment on column public.reporter_devices.trusted_at is
  'When an owner marked this device as their own client (a script or test rig). A trusted device is never flagged by the anti-gaming checks.';
comment on column public.reporter_devices.trusted_by is
  'The console user who marked the device as their own.';
