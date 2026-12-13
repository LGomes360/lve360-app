-- Apply before enabling PR197. Existing rows remain unattributed.
-- Existing PK id identifies a transport attempt. No new browser privileges.
alter table public.ai_generation_ledger
  add column operation_id uuid,
  add column generation_id uuid,
  add column attempt_number smallint check (attempt_number between 1 and 3),
  add column actor_id uuid references auth.users(id) on delete set null,
  add column actor_kind text check (actor_kind in ('founder','customer','system','test','unknown')),
  add column environment text check (environment in ('production','preview','local','ci','unknown')),
  add column workflow text,
  add column deployment_version text,
  add column provider_project text,
  add column provider_key_id text,
  add column provider_request_id text,
  add column provider_response_id text,
  add column actual_model text,
  add column started_at timestamptz,
  add column finished_at timestamptz,
  add column usage_coverage text check (usage_coverage in ('complete','partial','unknown')),
  add column price_version text,
  add column price_coverage text check (price_coverage in ('estimated','unpriced','unknown')),
  add column application_outcome text check (application_outcome in ('accepted','rejected','failed','timeout','aborted')),
  add column report_id uuid references public.stacks(id) on delete set null;

create unique index ai_ledger_attempt on public.ai_generation_ledger(generation_id, attempt_number)
  where generation_id is not null;
create index ai_ledger_operation on public.ai_generation_ledger(operation_id) where operation_id is not null;
create index ai_ledger_actor on public.ai_generation_ledger(actor_id) where actor_id is not null;
create index ai_ledger_report on public.ai_generation_ledger(report_id) where report_id is not null;
grant update (application_outcome, report_id) on public.ai_generation_ledger to service_role;
-- Rollback: restore PR196 application first. Retain nullable columns and history.
-- revoke update (application_outcome, report_id) on public.ai_generation_ledger from service_role;
