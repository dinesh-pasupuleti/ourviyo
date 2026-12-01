-- Migration 9 (Phase 3, stage 3A): OTP-only authentication enforcement via the Custom Access Token Hook.
-- docs/AUTH_PASSWORD_PATH.md. Ourviyo signs in with email codes only, but Supabase's password endpoints stay reachable
-- with the public key, which allows ACCOUNT PRE-HIJACKING (an attacker registers a friend's address with a password;
-- if it survives the friend's code sign-in the attacker can sign in as the friend). This hook rejects every token
-- issuance whose authentication_method is 'password', so a password can never produce a session, whatever the Auth
-- server's upstream behaviour. It does NOT touch auth.users (all existing accounts, even OTP-created ones, carry
-- random password hashes; rewriting managed rows was judged riskier and unverifiable).
-- This migration only creates the function and its grants (inert until the hook is enabled in the hosted Auth
-- configuration, a separate approved change: auth.hook.custom_access_token). Deny-list on purpose: an allow-list would
-- brick sign-in if the Auth server adds a method. Pure function, no table access: it cannot fail on data or locks.
-- Rollback: disable the hook in hosted config (login recovers at once); drop the function in a later migration if wished.
set local role postgres;

create function private.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if event ->> 'authentication_method' = 'password' then
    return pg_catalog.jsonb_build_object('error', pg_catalog.jsonb_build_object('http_code', 403, 'message', 'Password sign-in is disabled. Use an email code.'));
  end if;
  return event;
end $$;

revoke all on function private.custom_access_token_hook(jsonb) from public, anon, authenticated, service_role;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.custom_access_token_hook(jsonb) to supabase_auth_admin;
