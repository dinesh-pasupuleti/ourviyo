set local role postgres;
drop function if exists public.get_opened_stories(uuid[]), public.mark_story_opened(uuid), private.api_get_opened_stories(uuid[]), private.api_mark_story_opened(uuid),
  private.get_opened_stories_core(uuid, uuid[]), private.mark_story_opened_core(uuid, timestamptz, uuid);
drop table if exists public.story_opens;
