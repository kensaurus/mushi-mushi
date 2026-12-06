-- J7 (user-walk, 2026-12-06): an app with no live site (a local or desktop app, lazycow-studio
-- on 127.0.0.1) was told "Is my site up? Not watched · Turn on the live-site watch" and "Add your
-- live site address". The owner says so once; Home shows the site light as not applicable.
-- An explicit choice, never derived: a real site that is merely new keeps its watch prompt. Home
-- only SUGGESTS the choice when every SDK check-in came from a local address.
-- Additive, default false: every existing app keeps today's behaviour.
--
-- Down: alter table public.projects drop column if exists no_live_site;

alter table public.projects
  add column if not exists no_live_site boolean not null default false;

comment on column public.projects.no_live_site is
  'The owner marked this app as having no live site: Home shows the site light as not applicable and stops asking for a live-site address.';
