set local role postgres;
drop function if exists public.get_circle_participation(uuid, date), public.get_circle_milestones(), private.api_get_circle_participation(uuid, date), private.api_get_circle_milestones(),
  private.get_circle_participation_core(uuid, timestamptz, uuid, date), private.get_circle_milestones_core(uuid, timestamptz);
