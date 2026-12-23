set local role postgres;
drop function if exists public.answer_mystery(uuid, uuid, uuid), public.get_mystery_photos(uuid), private.api_answer_mystery(uuid, uuid, uuid), private.api_get_mystery_photos(uuid),
  private.answer_mystery_core(uuid, timestamptz, uuid, uuid, uuid), private.get_mystery_photos_core(uuid, timestamptz, uuid), private.mystery_pick_core(uuid, timestamptz, uuid);
drop table if exists public.mystery_guesses;
