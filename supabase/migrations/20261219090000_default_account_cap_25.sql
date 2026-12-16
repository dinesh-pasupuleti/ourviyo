-- Migration 36: the initial account cap becomes 25 confirmed accounts (owner decision, 16 December 2026).
-- Default only, for a new project. An existing project keeps whatever its owner has set; change it with
-- `scripts/ops/admin.py <ref> limits max_accounts <n>` (production: docs/RELEASE.md section C2).
-- Counting (confirmed, non-demo) and enforcement (migrations 34 and 35) are unchanged.
set local role postgres;
alter table public.app_config alter column max_accounts set default 25;
