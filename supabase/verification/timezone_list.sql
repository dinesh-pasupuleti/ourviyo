-- READ ONLY single SELECT: every zone name accepted by private.is_valid_timezone (same rules as the server).
-- Regenerate src/features/profile/timezone-list.ts with scripts/gen-timezone-list.py when tzdata changes.
select coalesce(jsonb_agg(z.name order by z.name), '[]'::jsonb) as zones
  from pg_catalog.pg_timezone_names z
 where z.name !~ '^(posix|right)/' and z.name <> 'Factory';
