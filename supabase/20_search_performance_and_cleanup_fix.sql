-- P0 Migration: Search Performance Indexes, Batched/Timeout-Safe daily_cleanup, and Alert Cooldowns
-- Apply in Supabase SQL Editor (or psql) for project soavcohpsjxclrvarsvn.

-- 1. Enable pg_trgm for fast ILIKE '%...%' text search
create extension if not exists pg_trgm;

-- Trigram GIN indexes for runSearch / listings.js text search
create index if not exists idx_listings_title_trgm
  on public.listings using gin (title gin_trgm_ops);

create index if not exists idx_listings_district_trgm
  on public.listings using gin (district gin_trgm_ops);

create index if not exists idx_listings_raw_text_trgm
  on public.listings using gin (raw_text gin_trgm_ops)
  where raw_text is not null;

-- 2. B-tree indexes for filtering, sorting, and cleanup
create index if not exists idx_listings_active_search
  on public.listings (deal_type, property_type, created_at desc)
  where label_kind is distinct from 'agent' and is_duplicate is not true;

create index if not exists idx_listings_created_at_desc
  on public.listings (created_at desc);

create index if not exists idx_listings_cleanup_age
  on public.listings ((coalesce(published_at, created_at)), id);

-- 3. Fix daily_cleanup() statement timeout:
--    - Set local statement_timeout = '120s'
--    - In live mode (not p_dry_run), skip the 3 expensive full-table count(*) scans
--    - Default p_batch_size lowered to 500 for fast, bounded batches
create or replace function public.daily_cleanup(
  p_keep_days integer default 14,
  p_keep_agent_days integer default 30,
  p_text_days integer default 7,
  p_batch_size integer default 500,
  p_dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_purge_cutoff timestamptz;
  v_agent_cutoff timestamptz;
  v_text_cutoff timestamptz;
  v_slim_candidates bigint := null;
  v_trim_candidates bigint := null;
  v_purge_candidates bigint := null;
  v_slimmed integer := 0;
  v_trimmed integer := 0;
  v_purged integer := 0;
  v_ids text[];
begin
  perform set_config('statement_timeout', '120000', true);

  if p_keep_days < 7 or p_keep_days > 90 then
    raise exception 'p_keep_days must be between 7 and 90';
  end if;
  if p_keep_agent_days < p_keep_days or p_keep_agent_days > 180 then
    raise exception 'p_keep_agent_days must be between p_keep_days and 180';
  end if;
  if p_text_days < 2 or p_text_days > p_keep_days then
    raise exception 'p_text_days must be between 2 and p_keep_days';
  end if;
  if p_batch_size < 100 or p_batch_size > 20000 then
    raise exception 'p_batch_size must be between 100 and 20000';
  end if;

  v_purge_cutoff := now() - make_interval(days => p_keep_days);
  v_agent_cutoff := now() - make_interval(days => p_keep_agent_days);
  v_text_cutoff  := now() - make_interval(days => p_text_days);

  if p_dry_run then
    select count(*) into v_slim_candidates
      from public.listings l
      where l.raw_text is not null
        and (l.label_kind = 'agent' or coalesce(l.published_at, l.created_at) < v_text_cutoff);

    select count(*) into v_trim_candidates
      from public.listings l
      where jsonb_typeof(l.price_history) = 'array' and jsonb_array_length(l.price_history) > 30;

    select count(*) into v_purge_candidates
      from public.listings l
      where coalesce(l.published_at, l.created_at) <
              case when l.label_kind = 'agent' then v_agent_cutoff else v_purge_cutoff end
        and not coalesce(l.contacted, false)
        and not coalesce(l.flagged_agent, false)
        and l.assigned_to is null
        and l.notes is null;
  else
    if not pg_try_advisory_xact_lock(74190218) then
      raise exception 'another daily_cleanup run is active';
    end if;

    -- 1. raw_text
    with c as (
      select l.id from public.listings l
      where l.raw_text is not null
        and (l.label_kind = 'agent' or coalesce(l.published_at, l.created_at) < v_text_cutoff)
      limit p_batch_size
      for update skip locked
    )
    update public.listings l set raw_text = null from c where l.id = c.id;
    get diagnostics v_slimmed = row_count;

    -- 2. price_history: keep latest 30 entries
    with c as (
      select l.id from public.listings l
      where jsonb_typeof(l.price_history) = 'array' and jsonb_array_length(l.price_history) > 30
      limit p_batch_size
      for update skip locked
    )
    update public.listings l
      set price_history = (
        select coalesce(jsonb_agg(t.e order by t.n), '[]'::jsonb)
        from (
          select e, n
          from jsonb_array_elements(l.price_history) with ordinality as x(e, n)
          order by n desc
          limit 30
        ) t
      )
    from c where l.id = c.id;
    get diagnostics v_trimmed = row_count;

    -- 3. delete old listings
    with c as (
      select l.id from public.listings l
      where coalesce(l.published_at, l.created_at) <
              case when l.label_kind = 'agent' then v_agent_cutoff else v_purge_cutoff end
        and not coalesce(l.contacted, false)
        and not coalesce(l.flagged_agent, false)
        and l.assigned_to is null
        and l.notes is null
      order by coalesce(l.published_at, l.created_at), l.id
      limit p_batch_size
      for update skip locked
    )
    select coalesce(array_agg(id), array[]::text[]) into v_ids from c;

    if cardinality(v_ids) > 0 then
      delete from public.listings where id = any(v_ids);
      get diagnostics v_purged = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'slim_candidates', v_slim_candidates,
    'trim_candidates', v_trim_candidates,
    'purge_candidates', v_purge_candidates,
    'slimmed', v_slimmed,
    'trimmed', v_trimmed,
    'purged', v_purged,
    'batch_size', p_batch_size,
    'db_bytes', pg_database_size(current_database()),
    'listings_bytes', pg_total_relation_size('public.listings')
  );
end;
$$;

revoke all on function public.daily_cleanup(integer, integer, integer, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.daily_cleanup(integer, integer, integer, integer, boolean)
  to service_role;

ALTER FUNCTION public.daily_cleanup(integer, integer, integer, integer, boolean) SET statement_timeout = '120s';

-- 4. Persistent alert cooldowns across GitHub Actions runs
create table if not exists public.alert_cooldowns (
  key text primary key,
  last_sent_at timestamptz not null default now(),
  message text
);
alter table public.alert_cooldowns enable row level security;
revoke all on public.alert_cooldowns from anon, authenticated;
grant select, insert, update, delete on public.alert_cooldowns to service_role;

notify pgrst, 'reload schema';
