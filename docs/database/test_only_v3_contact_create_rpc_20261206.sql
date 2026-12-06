-- TEST ONLY: contact creation with explicit expected identity and stable UUID.
-- No privileged function, no financial writes, no change to existing policies.
create function public.finance_v3_create_contact(p_expected_owner uuid,p_id uuid,p_name text)
returns public.finance_v3_contacts
language plpgsql security invoker set search_path = '' as $$
declare
  result public.finance_v3_contacts%rowtype;
begin
  if auth.uid() is null or auth.uid() is distinct from p_expected_owner then
    raise exception 'Contact owner mismatch' using errcode='42501';
  end if;
  insert into public.finance_v3_contacts(id,name)
  values(p_id,p_name)
  on conflict (user_id,id) do nothing
  returning * into result;
  if not found then
    select * into result from public.finance_v3_contacts
    where user_id=p_expected_owner and id=p_id;
    if not found or result.name is distinct from p_name or result.version <> 1 or result.archived_at is not null then
      raise exception 'Contact creation conflict; refresh before retrying' using errcode='23505';
    end if;
  end if;
  return result;
end;
$$;
revoke all on function public.finance_v3_create_contact(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.finance_v3_create_contact(uuid,uuid,text) to authenticated;
