-- 20270101000000_ai_office_report_delete.rollback.sql
-- Rollback for 20270101000000_ai_office_report_delete.sql
-- DRAFT ONLY — run manually in the Supabase SQL editor only if the owner asks to
-- revert the report delete feature at the database level.
--
-- Restores the pre-migration state as far as it can be known from the repository:
--   * drops the owner-only DELETE policy
--   * removes the DELETE privilege from authenticated, anon and PUBLIC, leaving no
--     client role able to delete reports (the safe baseline; all existing read/insert
--     privileges and policies are untouched)
--
-- Before applying the forward migration, record the live pre-existing grants with the
-- preflight query in README.md. Supabase's default privileges may have granted DELETE
-- to anon/authenticated before (blocked by RLS, since no DELETE policy existed). If
-- that snapshot shows the grants existed and an exact restoration is required, run the
-- commented GRANT below after the REVOKE.

begin;

drop policy if exists ai_office_reports_owner_delete on public.ai_office_reports;

revoke delete on table public.ai_office_reports from authenticated, anon, public;

-- Optional exact restore (only if the pre-migration snapshot recorded these grants):
-- grant delete on table public.ai_office_reports to anon, authenticated;

commit;
