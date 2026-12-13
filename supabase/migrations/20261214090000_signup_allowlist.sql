-- Migration 29 (Phase 7, Cycle 2; security review M1): invite-only sign-up for the private beta.
-- The before-user-created Auth hook refuses any address whose hash the operator has not listed, so strangers cannot create
-- accounts or make the project send them mail. It is INERT until enabled in the Auth configuration (production only; the
-- development project's synthetic tests create accounts freely).
set local role postgres;

create table public.signup_allowlist (
  email_sha256 bytea primary key,
  added_at timestamptz not null default now()
);
alter table public.signup_allowlist enable row level security;
revoke all on table public.signup_allowlist from public, anon, authenticated, service_role;

create function private.before_user_created_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_email text := pg_catalog.lower(pg_catalog.btrim(event -> 'user' ->> 'email'));
begin
  if v_email is not null and exists (select 1 from public.signup_allowlist a
                                      where a.email_sha256 = pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8'))) then
    return '{}'::jsonb;
  end if;
  return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', 'signup_not_allowed'));
end $$;

revoke all on function private.before_user_created_hook(jsonb) from public, anon, authenticated, service_role;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.before_user_created_hook(jsonb) to supabase_auth_admin;
