-- TEST ONLY: Activity soft deletion. Never delete any financial record.
alter table public.finance_activities add column deleted_at timestamptz;
create function public.finance_activity_trash_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.deleted_at is not null then raise exception 'Cannot create deleted Activity';end if;
  return new;
 end if;
 if old.deleted_at is null and new.deleted_at is null then return new;end if;
 if auth.uid() is null or auth.uid() is distinct from old.user_id or new.version<>old.version+1 then raise exception 'Activity owner or version mismatch' using errcode='40001';end if;
 -- Deletion and restoration can ONLY change lifecycle metadata.
 if (to_jsonb(new)-array['deleted_at','status','version','updated_at']) is distinct from (to_jsonb(old)-array['deleted_at','status','version','updated_at']) then raise exception 'Activity trash cannot change any original details';end if;
 if old.deleted_at is null then
  if new.status is distinct from (case when old.status='active' then 'paused' else old.status end) then raise exception 'Pause an active Activity when deleting';end if;
  new.deleted_at:=statement_timestamp();
 elsif new.deleted_at is null then
  if statement_timestamp()>=old.deleted_at+interval '720 hours' then raise exception 'Activity recovery period has expired';end if;
  if new.status is distinct from old.status then raise exception 'Restore without changing Activity status';end if;
 else
  raise exception 'Deleted Activity is read-only';
 end if;
 return new;
end $$;
revoke all on function public.finance_activity_trash_guard() from public,anon,authenticated;
create trigger finance_activity_trash_guard before insert or update on public.finance_activities for each row execute function public.finance_activity_trash_guard();

-- Lock the parent row when changing a linked bill, link or split, so a
-- simultaneous deletion on another device cannot change archived contents.
create function public.finance_activity_assert_not_deleted(p_owner uuid,p_activity uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare deleted timestamptz;
begin
 select a.deleted_at into deleted from public.finance_activities a where a.id=p_activity and a.user_id=p_owner for share;
 if not found then raise exception 'Activity not found for owner' using errcode='42501';end if;
 if deleted is not null then raise exception 'Deleted Activity is read-only; restore it first';end if;
end $$;
revoke all on function public.finance_activity_assert_not_deleted(uuid,uuid) from public,anon;
grant execute on function public.finance_activity_assert_not_deleted(uuid,uuid) to authenticated;
create function public.finance_activity_trash_link_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op<>'INSERT' then perform public.finance_activity_assert_not_deleted(old.user_id,old.activity_id);end if;
 if tg_op<>'DELETE' then
  if tg_op='INSERT' or new.activity_id is distinct from old.activity_id then perform public.finance_activity_assert_not_deleted(new.user_id,new.activity_id);end if;
  perform 1 from public.records r where r.id=new.record_id and r.user_id=new.user_id for share;
  return new;
 end if;
 return old;
end $$;
revoke all on function public.finance_activity_trash_link_guard() from public,anon,authenticated;
create trigger finance_activity_trash_link_guard before insert or update or delete on public.finance_activity_links for each row execute function public.finance_activity_trash_link_guard();
create function public.finance_activity_trash_record_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare a uuid;
begin
 for a in select l.activity_id from public.finance_activity_links l where l.user_id=old.user_id and l.record_id=old.id and l.removed_at is null loop
  perform public.finance_activity_assert_not_deleted(old.user_id,a);
 end loop;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
revoke all on function public.finance_activity_trash_record_guard() from public,anon,authenticated;
create trigger finance_activity_trash_record_guard before update or delete on public.records for each row execute function public.finance_activity_trash_record_guard();
create function public.finance_activity_trash_split_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 perform public.finance_activity_assert_not_deleted(new.user_id,new.activity_id);
 return new;
end $$;
revoke all on function public.finance_activity_trash_split_guard() from public,anon,authenticated;
create trigger activity_split_trash_guard before insert on public.finance_activity_split_entries for each row execute function public.finance_activity_trash_split_guard();
