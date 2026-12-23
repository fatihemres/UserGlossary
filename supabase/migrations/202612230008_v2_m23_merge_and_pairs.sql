-- User Glossary V2 / M2.3 Extension — Account > Product > Language Pair Hierarchy,
-- Customer Glossary Safe Merge Batch Op, and Archived-Category Protection.
-- Append-only migration preserving migrations 001-007, pg-safeupdate WHERE
-- predicates, RLS, empty search_path, creator immutability and private function grants.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.accounts, public.products, public.categories, public.glossary_entries in share row exclusive mode;

-- 1. Explicit Account > Product > Language Pair catalog (product_id NULL = account-wide All).
create table public.language_pairs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id),
  product_id uuid null,
  foreign key (account_id, product_id) references public.products(account_id, id),
  source_locale text not null check (
    source_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'
  ),
  target_locale text not null check (
    target_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'
  ),
  check (source_locale <> target_locale),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index active_language_pairs
  on public.language_pairs (account_id, product_id, source_locale, target_locale)
  nulls not distinct
  where archived_at is null;

create index language_pairs_account_lookup
  on public.language_pairs (account_id)
  where archived_at is null;

-- Backfill existing active glossary language pairs strictly without moving or altering entries.
insert into public.language_pairs (account_id, product_id, source_locale, target_locale)
select distinct e.account_id, e.product_id, e.source_locale, e.target_locale
from public.glossary_entries e
where e.archived_at is null
on conflict do nothing;

alter table public.language_pairs enable row level security;
revoke all on public.language_pairs from public, anon, authenticated;
grant select on public.language_pairs to authenticated;
create policy member_read on public.language_pairs
  for select to authenticated
  using ((select glossary_private.is_member()));

-- 2. Extend glossary_snapshot with archivedCategories (prevents silent reactivation/shadowing)
-- and languagePairs (Account > Product > Language pair hierarchy).
create or replace function public.glossary_snapshot(p_account uuid, p_source text, p_target text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare selected uuid;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  select id into selected from public.accounts where archived_at is null
    order by (id=p_account) desc,name,id limit 1;
  return jsonb_build_object(
    'accountId',selected,
    'accounts',coalesce((select jsonb_agg(a order by name,id) from public.accounts a where archived_at is null),'[]'),
    'products',coalesce((select jsonb_agg(p order by name,id) from public.products p where account_id=selected and archived_at is null),'[]'),
    'categories',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'notes',c.notes,'isDefault',c.is_default,'revision',c.revision
    ) order by c.is_default desc,c.name,c.id) from public.categories c where c.archived_at is null),'[]'),
    'archivedCategories',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name
    ) order by c.name,c.id) from public.categories c where c.archived_at is not null),'[]'),
    'languagePairs',coalesce((
      select jsonb_agg(jsonb_build_object(
        'accountId',lp.account_id,
        'productId',lp.product_id,
        'sourceLocale',lp.source_locale,
        'targetLocale',lp.target_locale
      ) order by lp.source_locale,lp.target_locale,lp.product_id nulls first)
      from (
        select distinct src.account_id, src.product_id, src.source_locale, src.target_locale
        from (
          select account_id, product_id, source_locale, target_locale
          from public.language_pairs
          where account_id = selected and archived_at is null
          union
          select account_id, product_id, source_locale, target_locale
          from public.glossary_entries
          where account_id = selected and archived_at is null
        ) src
        left join public.products p on p.id = src.product_id
        where src.product_id is null or p.archived_at is null
      ) lp
    ),'[]'),
    'entries',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'accountId',account_id,'productId',product_id,'categoryId',category_id,
      'sourceLocale',source_locale,'targetLocale',target_locale,'source',source,'target',target,
      'partOfSpeech',part_of_speech,'provenance',provenance,'examples',examples,'notes',notes,
      'revision',revision,'createdAt',created_at,'createdBy',created_by,
      'updatedAt',updated_at,'updatedBy',updated_by
    ) order by id) from public.glossary_entries
      where account_id=selected and source_locale=p_source and target_locale=p_target and archived_at is null),'[]'),
    'revision',(select revision from public.glossary_state),
    'changedAt',(select changed_at from public.glossary_state)
  );
end $$;

-- 3. Update glossary_private.apply_change to support kind='language_pair',
-- block silently shadowing archived categories, and auto-register term language pairs.
create or replace function glossary_private.apply_change(kind text, action text, item jsonb, pending uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  default_cat uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  row_id uuid := (item->>'id')::uuid;
  expected integer := (item->>'revision')::integer;
  parent uuid := (item->>'accountId')::uuid;
  product uuid := (item->>'productId')::uuid;
  cat_id uuid := coalesce(nullif(item->>'categoryId', '')::uuid, default_cat);
  pos text := nullif(item->>'partOfSpeech', '');
  prov text := nullif(item->>'provenance', '');
  ex jsonb := case when item ? 'examples' and item->'examples' is not null then item->'examples' else '[]'::jsonb end;
  title text := glossary_private.canonical(item->>'name');
  note text := coalesce(item->>'notes', '');
  stamp timestamptz;
  version bigint;
  entry public.glossary_entries;
  cat_row public.categories;
  affected integer;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if kind is null or kind not in ('account','product','category','language_pair','term') or action is null
    or action not in ('create','edit','archive','restore') then raise exception 'Invalid operation'; end if;
  select revision into strict version from public.glossary_state for update;
  stamp := clock_timestamp();
  if kind in ('account','product','category') and action in ('create','edit')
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
  elsif kind='category' then
    if action='create' then
      if exists(
        select from public.categories
        where glossary_private.fold(name, 'und') = glossary_private.fold(title, 'und')
          and archived_at is not null
      ) then
        raise exception 'Archived category exists';
      end if;
      insert into public.categories(name,notes) values(title,note) returning id into row_id;
    else
      select * into cat_row from public.categories where id=row_id;
      if not found then raise exception 'Stale revision'; end if;
      if cat_row.is_default then raise exception 'Default category cannot be changed'; end if;
      if cat_row.revision is distinct from expected or (cat_row.archived_at is not null) <> (action='restore') then
        raise exception 'Stale revision';
      end if;
      if action='archive' and exists(select from public.glossary_entries where category_id=row_id and archived_at is null) then
        if coalesce(item->>'reassignToGeneral','false') <> 'true' then
          raise exception 'Active dependents';
        end if;
        for entry in
          update public.glossary_entries
          set category_id=default_cat, revision=revision+1, updated_at=stamp, updated_by=auth.uid()
          where category_id=row_id and archived_at is null
          returning *
        loop
          insert into public.entry_history(entry_id,revision,operation,snapshot)
          values(entry.id,entry.revision,'edit',to_jsonb(entry));
        end loop;
      end if;
      update public.categories set name=case when action='edit' then title else name end,
        notes=case when action='edit' then note else notes end,
        archived_at=case when action='archive' then stamp end, updated_at=stamp, revision=revision+1
        where id=row_id and revision=expected and not is_default and (archived_at is not null)=(action='restore');
    end if;
  elsif kind='language_pair' then
    if action<>'create' then raise exception 'Invalid operation'; end if;
    if not exists(select from public.accounts where id=parent and archived_at is null)
      or (product is not null and not exists(select from public.products where id=product and account_id=parent and archived_at is null))
      then raise exception 'Inactive scope'; end if;
    insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
    values (parent, product, item->>'sourceLocale', item->>'targetLocale')
    on conflict (account_id, product_id, source_locale, target_locale) where archived_at is null
    do nothing
    returning id into row_id;
    if row_id is null then
      select id into row_id from public.language_pairs
      where account_id = parent
        and product_id is not distinct from product
        and source_locale = item->>'sourceLocale'
        and target_locale = item->>'targetLocale'
        and archived_at is null
      limit 1;
      return row_id;
    end if;
  else
    if action='create' then
      insert into public.glossary_entries(
        account_id,product_id,category_id,source_locale,target_locale,
        source,target,part_of_speech,provenance,examples,notes,created_by,updated_by
      )
      values(
        parent,product,cat_id,item->>'sourceLocale',item->>'targetLocale',
        item->>'source',item->>'target',pos,prov,ex,note,auth.uid(),auth.uid()
      )
      returning * into entry;
    elsif action='edit' then
      update public.glossary_entries
      set source=item->>'source',
          target=item->>'target',
          notes=note,
          product_id=product,
          category_id=case when item ? 'categoryId' then cat_id else category_id end,
          part_of_speech=case when item ? 'partOfSpeech' then pos else part_of_speech end,
          provenance=case when item ? 'provenance' then prov else provenance end,
          examples=case when item ? 'examples' then ex else examples end,
          revision=revision+1,
          updated_at=stamp,
          updated_by=auth.uid()
      where id=row_id and revision=expected and archived_at is null and account_id=parent
        and source_locale=item->>'sourceLocale' and target_locale=item->>'targetLocale'
      returning * into entry;
    else
      update public.glossary_entries
      set archived_at=case when action='archive' then stamp end,
          revision=revision+1,
          updated_at=stamp,
          updated_by=auth.uid()
      where id=row_id and revision=expected and (archived_at is not null)=(action='restore')
      returning * into entry;
    end if;
    if not found then raise exception 'Stale revision'; end if;
    row_id := entry.id;
    if not exists(select from public.accounts where id=entry.account_id and archived_at is null)
      or (entry.product_id is not null and not exists(select from public.products where id=entry.product_id and archived_at is null))
      then raise exception 'Inactive scope'; end if;
    if not exists(select from public.categories where id=entry.category_id and archived_at is null)
      then raise exception 'Inactive category'; end if;
    if action<>'archive' then
      perform 1 from public.glossary_entries e
      where e.account_id=entry.account_id and e.id<>entry.id and e.id<>all(pending)
        and e.source_locale=entry.source_locale and e.target_locale=entry.target_locale
        and e.archived_at is null
        and (entry.product_id is null or e.product_id is null or e.product_id=entry.product_id)
        and (e.part_of_speech is not distinct from entry.part_of_speech
          or e.part_of_speech is null or entry.part_of_speech is null)
        and glossary_private.fold_key(e.source,e.source_locale)=glossary_private.fold_key(entry.source,entry.source_locale)
        and glossary_private.fold(e.source,e.source_locale)=glossary_private.fold(entry.source,entry.source_locale)
        and (glossary_private.canonical(e.target)<>glossary_private.canonical(entry.target)
          or glossary_private.canonical(e.notes)<>glossary_private.canonical(entry.notes))
        and ((item->>'reviewedRevision')::bigint is distinct from version
          or (glossary_private.canonical(e.notes)='' and glossary_private.canonical(entry.notes)=''))
      limit 1;
      if found then raise exception 'Review alternatives'; end if;
      insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
      values (entry.account_id, entry.product_id, entry.source_locale, entry.target_locale)
      on conflict do nothing;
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

-- 4. Update glossary_private.batch with op='merge_customer' for atomic Customer Glossary
-- update/create imports while strictly blocking overwrites of non-customer entries.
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
  update_idx integer := 0;
  merge_action text;
  n integer := 0;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if op is null or op not in ('create','merge_customer','move','archive','restore')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 1000
    or octet_length(items::text)>8388608 or (op='move' and not context ? 'destination')
    then raise exception 'Invalid batch'; end if;
  select revision into strict version from public.glossary_state for update;
  if version is distinct from (context->>'revision')::bigint then raise exception 'Stale revision'; end if;
  if op in ('move','archive','restore') and
     (select count(distinct (value->>'id')::uuid) from jsonb_array_elements(items)) <> jsonb_array_length(items)
    then raise exception 'Each batch entry must have a distinct ID'; end if;
  if op = 'merge_customer' then
    if exists (
      select 1 from jsonb_array_elements(items) elem
      where elem->>'mergeAction' is null or elem->>'mergeAction' not in ('create','update')
    ) then
      raise exception 'Invalid batch';
    end if;
    if (
      select count(distinct (value->>'id')::uuid)
      from jsonb_array_elements(items)
      where value->>'mergeAction' = 'update'
    ) <> (
      select count(*)
      from jsonb_array_elements(items)
      where value->>'mergeAction' = 'update'
    ) then
      raise exception 'Each batch entry must have a distinct ID';
    end if;
    select coalesce(array_agg((value->>'id')::uuid order by ordinality), '{}')
      into pending
      from jsonb_array_elements(items) with ordinality
      where value->>'mergeAction' = 'update';
  end if;
  if filter_id is not null and not exists(select from public.products where id=filter_id and account_id=acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  if op='move' then
    select array_agg((value->>'id')::uuid order by ordinality) into pending
      from jsonb_array_elements(items) with ordinality;
  end if;

  for input in
    select value from jsonb_array_elements(items) with ordinality
    order by
      case
        when op='merge_customer' and value->>'mergeAction'='update' then 0
        when op='merge_customer' then 1
        else 0
      end,
      case
        when op='create' or (op='merge_customer' and value->>'mergeAction'='create')
          then glossary_private.canonical(value->>'notes') <> ''
      end,
      ordinality
  loop
    if op='create' then
      if jsonb_typeof(input->'source') is distinct from 'string' or jsonb_typeof(input->'target') is distinct from 'string'
        or jsonb_typeof(input->'notes') is distinct from 'string' or not input ? 'productId'
        or greatest(length(input->>'source'),length(input->>'target'),length(input->>'notes'))>16000
        or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
        or (input ? 'examples' and input->'examples' is not null and not glossary_private.valid_examples(input->'examples'))
        then raise exception 'Invalid batch'; end if;
      payload := input - 'id' - 'revision' - 'createdBy' - 'createdAt';
      if payload->>'accountId' is distinct from acct::text
        or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
        or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
      perform glossary_private.apply_change('term','create',
        payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end),
        '{}');
    elsif op='merge_customer' then
      merge_action := input->>'mergeAction';
      if jsonb_typeof(input->'source') is distinct from 'string'
        or jsonb_typeof(input->'target') is distinct from 'string'
        or (input ? 'notes' and jsonb_typeof(input->'notes') is distinct from 'string')
        or greatest(length(input->>'source'),length(input->>'target'),length(coalesce(input->>'notes','')))>16000
        or (input ? 'examples' and input->'examples' is not null and not glossary_private.valid_examples(input->'examples'))
        then raise exception 'Invalid batch'; end if;
      if merge_action = 'update' then
        update_idx := update_idx + 1;
        select * into current_entry from public.glossary_entries
          where id=(input->>'id')::uuid and revision=(input->>'revision')::integer
            and archived_at is null
            and account_id=acct
            and source_locale=context->>'sourceLocale'
            and target_locale=context->>'targetLocale'
            and (filter_id is null or product_id is null or product_id=filter_id);
        if not found then raise exception 'Stale revision'; end if;
        if current_entry.provenance is distinct from 'customer_glossary' then
          raise exception 'Cannot overwrite non-customer glossary entry';
        end if;
        payload := jsonb_build_object(
          'id', current_entry.id,
          'revision', current_entry.revision,
          'accountId', acct,
          'productId', current_entry.product_id,
          'sourceLocale', current_entry.source_locale,
          'targetLocale', current_entry.target_locale,
          'source', input->>'source',
          'target', input->>'target',
          'categoryId', case when input ? 'categoryId' and nullif(input->>'categoryId','') is not null
                             then (input->>'categoryId')::uuid else current_entry.category_id end,
          'partOfSpeech', case when input ? 'partOfSpeech' and nullif(input->>'partOfSpeech','') is not null
                               then input->>'partOfSpeech' else current_entry.part_of_speech end,
          'provenance', 'customer_glossary',
          'examples', case when input ? 'examples' and input->'examples' is not null
                           then input->'examples' else current_entry.examples end,
          'notes', case when input ? 'notes' and input->'notes' is not null
                        then input->>'notes' else current_entry.notes end
        );
        perform glossary_private.apply_change('term','edit',
          payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end),
          pending[update_idx+1:]);
      else
        if not input ? 'productId'
          or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
          then raise exception 'Invalid batch'; end if;
        payload := (input - 'id' - 'revision' - 'createdBy' - 'createdAt' - 'mergeAction')
          || jsonb_build_object('provenance', 'customer_glossary');
        if payload->>'accountId' is distinct from acct::text
          or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
          or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
        perform glossary_private.apply_change('term','create',
          payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end),
          '{}');
      end if;
    else
      select * into current_entry from public.glossary_entries
        where id=(input->>'id')::uuid and revision=(input->>'revision')::integer
        and account_id=acct and source_locale=context->>'sourceLocale' and target_locale=context->>'targetLocale'
        and (filter_id is null or product_id is null or product_id=filter_id);
      if not found then raise exception 'Stale revision'; end if;
      payload := jsonb_build_object(
        'id',current_entry.id,'revision',current_entry.revision,
        'accountId',acct,'sourceLocale',current_entry.source_locale,'targetLocale',current_entry.target_locale,
        'source',current_entry.source,'target',current_entry.target,'notes',current_entry.notes,
        'productId',dest,'categoryId',current_entry.category_id,'partOfSpeech',current_entry.part_of_speech,
        'provenance',current_entry.provenance,'examples',current_entry.examples
      );
      perform glossary_private.apply_change('term',case when op='move' then 'edit' else op end,
        payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end),
        pending[n+2:]);
    end if;
    n:=n+1;
  end loop;
  return n;
end $$;
revoke all on function glossary_private.batch(text,jsonb,jsonb) from public, anon;
grant execute on function glossary_private.batch(text,jsonb,jsonb) to authenticated;

commit;
