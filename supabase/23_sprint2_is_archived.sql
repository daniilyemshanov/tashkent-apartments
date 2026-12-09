-- Sprint 2: Archive gone (404/410) listings without deleting CRM history

alter table public.listings
  add column if not exists is_archived boolean not null default false;

create index if not exists idx_listings_not_archived
  on public.listings (created_at desc)
  where is_archived is not true;

notify pgrst, 'reload schema';
