-- Apply once before enabling the collection form. All writes are atomic.
-- Only the backend's service-role key can invoke this function.
begin;
-- Preserve the dashboard's current lookup/read access while preventing public writes.
alter table public.dumpsters enable row level security;
alter table public.fulfilled_pickups enable row level security;
alter table public.pickup_schedule_entries enable row level security;
drop policy if exists dashboard_read_bins on public.dumpsters;
create policy dashboard_read_bins on public.dumpsters for select to anon, authenticated using (true);
drop policy if exists dashboard_read_pickups on public.fulfilled_pickups;
create policy dashboard_read_pickups on public.fulfilled_pickups for select to anon, authenticated using (true);
drop policy if exists dashboard_read_schedule on public.pickup_schedule_entries;
create policy dashboard_read_schedule on public.pickup_schedule_entries for select to anon, authenticated using (true);

create or replace function public.submit_dashboard_pickup(entry jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  bin public.dumpsters%rowtype;
  scheduled public.pickup_schedule_entries%rowtype;
  form text := entry->>'form_id';
  schedule_id bigint := (entry->>'schedule_id')::bigint;
begin
  perform pg_advisory_xact_lock(hashtext(form));
  if exists (select 1 from public.fulfilled_pickups where form_id = form) then
    return jsonb_build_object('id', form, 'alreadySaved', true);
  end if;
  select * into bin from public.dumpsters where id = entry->>'dumpster_id';
  if not found then raise exception 'Unknown bin'; end if;
  if (entry->>'contaminated')::boolean and not exists (
    select 1 from public.contamination_categories where id = entry->>'contamination_category_id'
  ) then raise exception 'Unknown contamination category'; end if;
  if schedule_id is not null then
    select * into scheduled from public.pickup_schedule_entries where id = schedule_id for update;
    if not found or scheduled.dumpster_id is distinct from bin.id then raise exception 'Invalid scheduled service'; end if;
    if scheduled.is_fulfilled or scheduled.form_id is not null then
      raise unique_violation using message = 'Scheduled service already recorded';
    end if;
  end if;
  insert into public.fulfilled_pickups (
    form_id, dumpster_id, employee_id, fulfilled_at, percent_full,
    is_contamination, contamination_category_id, is_overflow,
    driver_name, photo_url, additional_notes, service_status
  ) values (
    form, bin.id, nullif(entry->>'employee_id',''), (entry->>'fulfilled_at')::bigint,
    (entry->>'percent_full')::smallint, (entry->>'contaminated')::boolean,
    entry->>'contamination_category_id', (entry->>'is_overflow')::boolean,
    entry->>'driver_name', entry->>'photo_url', entry->>'notes', entry->>'status'
  );
  if schedule_id is not null and entry->>'status' in ('Completed','Delayed') then
    update public.pickup_schedule_entries set
      form_id = form, is_fulfilled = entry->>'status' in ('Completed','Delayed'),
      driver_name = entry->>'driver_name' where id = schedule_id;
  end if;
  if entry->'cost' is not null and entry->'cost' <> 'null'::jsonb then
    if bin.building_group is null then raise exception 'Bin has no building'; end if;
    insert into public.collection_costs (id, building_group, cost_month, amount_cents, currency, description, is_demo)
    values ('COST-' || form, bin.building_group, (entry->'cost'->>'month')::date,
      (entry->'cost'->>'amount_cents')::integer, 'USD', 'Entered with collection form', false);
  end if;
  return jsonb_build_object('id', form, 'alreadySaved', false);
end;
$$;
revoke all on function public.submit_dashboard_pickup(jsonb) from public, anon, authenticated;
grant execute on function public.submit_dashboard_pickup(jsonb) to service_role;
commit;
