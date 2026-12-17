begin;
-- Block concurrent writers during the compatibility check and index build.
lock table public.glossary_state in exclusive mode;
lock table public.accounts, public.products, public.glossary_entries in share row exclusive mode;

create function glossary_private.valid_field(v text) returns boolean
language sql immutable strict set search_path = '' as $$
  select length(v)<=16000 and v collate pg_catalog."C" !~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F\FFFE\FFFF]'
$$;
create function glossary_private.fold_key(v text, locale text) returns bytea
language sql immutable strict set search_path = '' as $$
  select sha256(convert_to(glossary_private.fold(v,locale),'UTF8'))
$$;
revoke all on function glossary_private.valid_field(text), glossary_private.fold_key(text,text)
  from public, anon, authenticated;

-- These checks include archived records. Abort the entire upgrade on failure.
alter table public.accounts add constraint account_safe_text check (
  glossary_private.valid_field(name) and glossary_private.valid_field(notes));
alter table public.products add constraint product_safe_text check (
  glossary_private.valid_field(name) and glossary_private.valid_field(notes));
alter table public.glossary_entries add constraint term_safe_text check (
  glossary_private.valid_field(source) and glossary_private.valid_field(target)
  and glossary_private.valid_field(notes));

create index active_fold_lookup on public.glossary_entries (
  account_id,source_locale,target_locale,glossary_private.fold_key(source,source_locale)
) where archived_at is null;

do $$
declare problem record;
begin
  select a.id as first_id,b.id as second_id into problem
  from public.glossary_entries a join public.glossary_entries b
    on a.account_id=b.account_id and a.source_locale=b.source_locale and a.target_locale=b.target_locale
    and a.id<b.id and (a.product_id is null or b.product_id is null or a.product_id=b.product_id)
    and glossary_private.fold_key(a.source,a.source_locale)=glossary_private.fold_key(b.source,b.source_locale)
    and glossary_private.fold(a.source,a.source_locale)=glossary_private.fold(b.source,b.source_locale)
  where a.archived_at is null and b.archived_at is null
    and glossary_private.canonical(a.notes)='' and glossary_private.canonical(b.notes)=''
    and glossary_private.canonical(a.target)<>glossary_private.canonical(b.target)
  limit 1;
  if found then
    raise exception 'Review overlapping blank-note translations % and % before upgrade',
      problem.first_id,problem.second_id;
  end if;
end $$;

-- Only the owner can supply pending IDs. A move compares each destination
-- with stationary entries and already moved rows, never obsolete positions.
create function glossary_private.apply_change(kind text, action text, item jsonb, pending uuid[])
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
  update public.glossary_state set revision=revision+1,changed_at=stamp;
  return row_id;
end $$;

revoke all on function glossary_private.apply_change(text,text,jsonb,uuid[])
  from public, anon, authenticated;

create or replace function glossary_private.mutate(kind text, action text, item jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  return glossary_private.apply_change(kind,action,item,'{}');
end $$;

-- One RPC transaction. Lock the reviewed workspace once, then reuse every M1
-- write invariant, including history, membership, active parents and uniqueness.
create or replace function glossary_private.batch(op text, context jsonb, items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  version bigint;
  acct uuid := (context->>'accountId')::uuid;
  filter_id uuid := (context->>'productId')::uuid;
  dest uuid := (context->>'destination')::uuid;
  input jsonb;
  current_entry public.glossary_entries;
  payload jsonb;
  pending uuid[] := '{}';
  n integer := 0;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if op is null or op not in ('create','move','archive','restore')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 1000
    or octet_length(items::text)>8388608 or (op='move' and not context ? 'destination')
    then raise exception 'Invalid batch'; end if;
  select revision into strict version from public.glossary_state for update;
  if version is distinct from (context->>'revision')::bigint then raise exception 'Stale revision'; end if;
  if filter_id is not null and not exists(select from public.products where id=filter_id and account_id=acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  if op='move' then
    select array_agg((value->>'id')::uuid order by ordinality) into pending
      from jsonb_array_elements(items) with ordinality;
  end if;
  -- Only creates need base-first processing. Preserve order within each
  -- group and keep the supplied values intact for identity and history.
  for input in
    select value from jsonb_array_elements(items) with ordinality
    order by case when op='create' then glossary_private.canonical(value->>'notes') <> '' end,
             ordinality
  loop
    if op='create' then
      if jsonb_typeof(input->'source') is distinct from 'string' or jsonb_typeof(input->'target') is distinct from 'string'
        or jsonb_typeof(input->'notes') is distinct from 'string' or not input ? 'productId'
        or greatest(length(input->>'source'),length(input->>'target'),length(input->>'notes'))>16000
        or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
        then raise exception 'Invalid batch'; end if;
      payload := input - 'id' - 'revision';
    else
      select * into current_entry from public.glossary_entries
        where id=(input->>'id')::uuid and revision=(input->>'revision')::integer
        and account_id=acct and source_locale=context->>'sourceLocale' and target_locale=context->>'targetLocale'
        and (filter_id is null or product_id is null or product_id=filter_id);
      if not found then raise exception 'Stale revision'; end if;
      payload := jsonb_build_object('id',current_entry.id,'revision',current_entry.revision,
        'accountId',acct,'sourceLocale',current_entry.source_locale,'targetLocale',current_entry.target_locale,
        'source',current_entry.source,'target',current_entry.target,'notes',current_entry.notes,'productId',dest);
    end if;
    if payload->>'accountId' is distinct from acct::text
      or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
      or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
    perform glossary_private.apply_change('term',case when op='move' then 'edit' else op end,
      payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end),
      pending[n+2:]);
    n:=n+1;
  end loop;
  return n;
end $$;

revoke all on function glossary_private.batch(text,jsonb,jsonb) from public, anon;
grant execute on function glossary_private.batch(text,jsonb,jsonb) to authenticated;
commit;
