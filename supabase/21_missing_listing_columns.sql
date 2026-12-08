-- Add missing runtime/classification column(s) to public.listings so DB schema stays in sync.
alter table public.listings
  add column if not exists seller_is_organization boolean default false;

notify pgrst, 'reload schema';
