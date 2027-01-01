-- 20270101000000_ai_office_report_delete.sql
-- DRAFT ONLY — not applied by this branch. Apply manually in the Supabase SQL editor
-- only after the owner approves it (see supabase/migrations/README.md).
--
-- Purpose
--   Let the signed-in office owner delete ONE report row from public.ai_office_reports
--   through PostgREST (the dashboard's "보고 삭제" flow):
--     DELETE /rest/v1/ai_office_reports?id=eq.<uuid>&select=id
--     Prefer: return=representation
--   with the owner's Supabase Auth access token (role `authenticated`) and the
--   publishable key only. No service_role key, no agent token, no new SECURITY DEFINER
--   function, and RLS stays enabled.
--
-- Minimal privilege
--   * DELETE on the table is revoked from PUBLIC and anon, and granted ONLY to
--     `authenticated` (the PostgREST role of any signed-in Supabase Auth user).
--   * A permissive RLS policy for DELETE, limited to `authenticated`, requires the
--     existing owner predicate office_private.is_office_owner() to be true.
--     A signed-in non-owner fails the USING check, so PostgREST deletes 0 rows.
--     Agents (publishable/anon key + x-office-token) run as anon: no DELETE grant,
--     no policy => permission denied.
--   * Reads, report inserts, agent connection RPCs and existing policies are not
--     modified. RLS is never disabled.
--
-- Assumptions verified only from repository code (NOT from the live database):
--   * public.ai_office_reports exists, has RLS enabled, and the owner can already
--     SELECT it (auth.js validates the owner through rpc/ai_office_is_owner, and the
--     dashboard lists reports through PostgREST).
--   * office_private.is_office_owner() exists, takes no arguments and returns boolean.
--   * No other DELETE/ALL policy exists on public.ai_office_reports.
--   The preflight block below aborts the whole transaction before any change if these
--   assumptions do not hold (re-running the same migration is safe: the policy created
--   here, ai_office_reports_owner_delete, is dropped and recreated).

begin;

-- 0. Preflight assertions (abort before any change if the live schema differs).
do $$
begin
  if to_regclass('public.ai_office_reports') is null then
    raise exception 'preflight: public.ai_office_reports not found';
  end if;
  if not coalesce((select c.relrowsecurity from pg_class c where c.oid = 'public.ai_office_reports'::regclass), false) then
    raise exception 'preflight: RLS is not enabled on public.ai_office_reports; refusing to proceed';
  end if;
  if to_regprocedure('office_private.is_office_owner()') is null then
    raise exception 'preflight: office_private.is_office_owner() not found';
  end if;
  if (select p.prorettype from pg_proc p where p.oid = 'office_private.is_office_owner()'::regprocedure) <> 'boolean'::regtype then
    raise exception 'preflight: office_private.is_office_owner() must return boolean';
  end if;
  if not coalesce((select p.prosecdef from pg_proc p where p.oid = 'office_private.is_office_owner()'::regprocedure), false) then
    raise notice 'note: office_private.is_office_owner() is not SECURITY DEFINER; confirm authenticated can execute it';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'ai_office_reports'
      and cmd in ('DELETE', 'ALL') and policyname <> 'ai_office_reports_owner_delete'
  ) then
    raise exception 'preflight: another DELETE/ALL policy already exists on public.ai_office_reports; review before applying';
  end if;
end $$;

-- 1. Table privileges: remove DELETE from PUBLIC/anon and grant it only to authenticated.
revoke delete on table public.ai_office_reports from public, anon, authenticated;
grant delete on table public.ai_office_reports to authenticated;

-- 2. Owner-only DELETE policy. Permissive (there must be at least one permissive
--    policy for DELETE to be allowed at all; a restrictive-only policy would deny all).
--    `(select ...)` evaluates the owner predicate once per statement.
drop policy if exists ai_office_reports_owner_delete on public.ai_office_reports;
create policy ai_office_reports_owner_delete
  on public.ai_office_reports
  as permissive
  for delete
  to authenticated
  using ((select office_private.is_office_owner()));

commit;
