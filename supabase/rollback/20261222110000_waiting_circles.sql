-- Rollback of 20261222110000_waiting_circles.sql
drop function if exists public.get_waiting_circles();
drop function if exists private.api_get_waiting_circles();
drop function if exists private.get_waiting_circles_core(uuid, timestamptz);
