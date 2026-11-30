-- Phase 1B infrastructure migration (PREPARED, NOT APPLIED).
-- Enables the extensions the scheduler design needs (docs/ARCHITECTURE.md section 11).
-- Infrastructure only: no product tables, functions or policies.
--
-- pg_cron : runs the one-minute SQL tick (and the daily cron.job_run_details cleanup).
-- pg_net  : lets the tick call an Edge Function only when work is due.
-- vault   : stores the project URL and the function-call credential. Secret VALUES are
--           never written in migrations; they are created out of band by the owner.
--
-- Both Supabase extensions create their own schemas (cron, net); neither is an exposed
-- API schema. Re-running is safe (idempotent).

-- Run as `postgres`. The CLI connects as a temporary no-inherit login role
-- (cli_login_postgres, a member of postgres with SET permission); without this line an
-- object could be owned by that expiring role, and ALTER DEFAULT PRIVILEGES FOR ROLE postgres
-- would be refused. SET LOCAL ends with the migration transaction and is a no-op for postgres.
set local role postgres;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault;
