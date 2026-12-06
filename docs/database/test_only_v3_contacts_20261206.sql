-- MH Finance V3 Phase 1: TEST ONLY. Do not execute against Production.
-- Additive contact schema; no alteration of any pre-existing table or policy.
create table public.finance_v3_contacts (
  id uuid not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  name text not null check (char_length(name) between 1 and 100 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  version bigint not null default 1 check (version between 1 and 9007199254740991),
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  archived_at timestamptz,
  primary key (user_id,id),
  check (updated_at >= created_at),
  check (archived_at is null or archived_at between created_at and updated_at)
);

alter table public.finance_v3_contacts enable row level security;
revoke all on table public.finance_v3_contacts from public, anon, authenticated;
grant select on table public.finance_v3_contacts to authenticated;
grant insert (id,name) on table public.finance_v3_contacts to authenticated;
grant update (name,archived_at,version) on table public.finance_v3_contacts to authenticated;

create policy finance_v3_contacts_owner_select on public.finance_v3_contacts
  for select to authenticated using ((select auth.uid()) = user_id);
create policy finance_v3_contacts_owner_insert on public.finance_v3_contacts
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy finance_v3_contacts_owner_update on public.finance_v3_contacts
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Identity, owner, creation time and version cannot be rewritten through direct API.
-- A rename and archive/restore are separate operations; timestamps come from the DB.
create function public.finance_v3_guard_contact_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  archive_changed boolean;
  name_changed boolean;
begin
  if new.id is distinct from old.id or new.user_id is distinct from old.user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Contact identity is immutable' using errcode='23514';
  end if;
  if new.version is distinct from old.version + 1 then
    raise exception 'Contact version conflict' using errcode='23514';
  end if;
  archive_changed := (new.archived_at is null) <> (old.archived_at is null);
  name_changed := new.name is distinct from old.name;
  if archive_changed = name_changed then
    raise exception 'Choose exactly one contact change' using errcode='23514';
  end if;
  new.updated_at := greatest(old.updated_at, statement_timestamp());
  if archive_changed then
    if new.archived_at is not null then new.archived_at := new.updated_at; end if;
  else
    new.archived_at := old.archived_at;
  end if;
  return new;
end;
$$;
revoke all on function public.finance_v3_guard_contact_update() from public, anon, authenticated;
create trigger finance_v3_contacts_guard_update
before update on public.finance_v3_contacts for each row
execute function public.finance_v3_guard_contact_update();

-- No DELETE/TRUNCATE grants or policies. No automatic history conversion.
-- Split transaction participants must later reference (user_id,id), not a name.
