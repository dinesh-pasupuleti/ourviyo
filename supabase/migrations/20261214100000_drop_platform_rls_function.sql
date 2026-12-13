-- Migration 30 (Phase 7): a project created with the dashboard's automatic-RLS option ships `public.rls_auto_enable()`, a
-- security definer function that client roles may execute. Migration 2 replaced its event trigger with the one that calls
-- `private.rls_auto_enable()`, so the public copy is unused. No-op where it does not exist. Without CASCADE: the drop fails,
-- and changes nothing, if anything still depends on it.
set local role postgres;
drop function if exists public.rls_auto_enable();
