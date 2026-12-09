-- Geo-engine upgrade: persistent cache for Yandex Geocoder (hits & negative misses)

create table if not exists public.geo_cache (
  query_key text primary key,
  district text,
  lat double precision,
  lng double precision,
  label text,
  precision text,
  created_at timestamptz not null default now()
);

alter table public.geo_cache enable row level security;
revoke all on public.geo_cache from anon, authenticated;
grant select, insert, update, delete on public.geo_cache to service_role;

notify pgrst, 'reload schema';
