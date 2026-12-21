begin;
-- Qualify the singleton glossary_state revision update for Supabase pg-safeupdate
-- (SQLSTATE 21000: UPDATE requires a WHERE clause). Preserves all 004 invariants,
-- locking order, history, search_path and private function grants.
create or replace function glossary_private.apply_change(kind text, action text, item jsonb, pending uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  row_id uuid := (item->>'id')::uuid;
  expected integer := (item->>'revision')::integer;
  parent uuid := (item->>'accountId')::uuid;
  product uuid := (item->>'productId')::uuid;
  title text := glossary_private.canonical(item->>'name');
  note text := coalesce(item->>'notes','');
  stamp timestamptz;
  version bigint;
  entry public.glossary_entries;
  affected integer;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if kind is null or kind not in ('account','product','term') or action is null
    or action not in ('create','edit','archive','restore') then raise exception 'Invalid operation'; end if;
  select revision into strict version from public.glossary_state for update;
  stamp := clock_timestamp();
  if kind in ('account','product') and action in ('create','edit')
    and (length(item->>'name')>100 or not glossary_private.valid_field(item->>'name')) then
    raise check_violation using message='Invalid catalog text';
  end if;

  if kind='account' then
    if action='archive' and (exists(select from public.products where account_id=row_id and archived_at is null)
      or exists(select from public.glossary_entries where account_id=row_id and archived_at is null))
      then raise exception 'Active dependents'; end if;
    if action='create' then
      insert into public.accounts(name,notes) values(title,note) returning id into row_id;
    else
      update public.accounts set name=case when action='edit' then title else name end,
        notes=case when action='edit' then note else notes end,
        archived_at=case when action='archive' then stamp end, updated_at=stamp, revision=revision+1
        where id=row_id and revision=expected and (archived_at is not null)=(action='restore');
    end if;
  elsif kind='product' then
    if action<>'create' then select account_id into parent from public.products where id=row_id; end if;
    if not exists(select from public.accounts where id=parent and archived_at is null) then raise exception 'Inactive account'; end if;
    if action='archive' and exists(select from public.glossary_entries where product_id=row_id and archived_at is null)
      then raise exception 'Active dependents'; end if;
    if action='create' then
      insert into public.products(account_id,name,notes) values(parent,title,note) returning id into row_id;
    else
      update public.products set name=case when action='edit' then title else name end,
        notes=case when action='edit' then note else notes end,
        archived_at=case when action='archive' then stamp end, updated_at=stamp, revision=revision+1
        where id=row_id and revision=expected and (archived_at is not null)=(action='restore');
    end if;
  else
    if action='create' then
      insert into public.glossary_entries(account_id,product_id,source_locale,target_locale,source,target,notes)
        values(parent,product,item->>'sourceLocale',item->>'targetLocale',item->>'source',item->>'target',note)
        returning * into entry;
    elsif action='edit' then
      update public.glossary_entries set source=item->>'source', target=item->>'target', notes=note,
        product_id=product, revision=revision+1, updated_at=stamp, updated_by=auth.uid()
        where id=row_id and revision=expected and archived_at is null and account_id=parent
          and source_locale=item->>'sourceLocale' and target_locale=item->>'targetLocale' returning * into entry;
    else
      update public.glossary_entries set archived_at=case when action='archive' then stamp end,
        revision=revision+1,updated_at=stamp,updated_by=auth.uid()
        where id=row_id and revision=expected and (archived_at is not null)=(action='restore') returning * into entry;
    end if;
    if not found then raise exception 'Stale revision'; end if;
    row_id := entry.id;
    if not exists(select from public.accounts where id=entry.account_id and archived_at is null)
      or (entry.product_id is not null and not exists(select from public.products where id=entry.product_id and archived_at is null))
      then raise exception 'Inactive scope'; end if;
    if action<>'archive' then
      perform 1 from public.glossary_entries e
      where e.account_id=entry.account_id and e.id<>entry.id and e.id<>all(pending)
        and e.source_locale=entry.source_locale and e.target_locale=entry.target_locale
        and e.archived_at is null
        and (entry.product_id is null or e.product_id is null or e.product_id=entry.product_id)
        and glossary_private.fold_key(e.source,e.source_locale)=glossary_private.fold_key(entry.source,entry.source_locale)
        and glossary_private.fold(e.source,e.source_locale)=glossary_private.fold(entry.source,entry.source_locale)
        and (glossary_private.canonical(e.target)<>glossary_private.canonical(entry.target)
          or glossary_private.canonical(e.notes)<>glossary_private.canonical(entry.notes))
        and ((item->>'reviewedRevision')::bigint is distinct from version
          or (glossary_private.canonical(e.notes)='' and glossary_private.canonical(entry.notes)=''))
      limit 1;
      if found then raise exception 'Review alternatives'; end if;
    end if;
    insert into public.entry_history(entry_id,revision,operation,snapshot)
      values(entry.id,entry.revision,action,to_jsonb(entry));
  end if;
  get diagnostics affected = row_count;
  if affected<>1 then raise exception 'Stale revision'; end if;
  update public.glossary_state set revision=revision+1,changed_at=stamp where singleton = true;
  return row_id;
end $$;

revoke all on function glossary_private.apply_change(text,text,jsonb,uuid[])
  from public, anon, authenticated;
commit;
