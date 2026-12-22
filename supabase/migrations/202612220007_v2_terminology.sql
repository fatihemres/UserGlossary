-- User Glossary V2 / M2.1 — Shared Categories, Part of Speech, Provenance,
-- Example Sentences, Immutable Creator Attribution & Homograph Integrity.
-- Append-only migration preserving migrations 001-006, pg-safeupdate WHERE
-- predicates, RLS, empty search_path and private function grants.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.accounts, public.products, public.glossary_entries in share row exclusive mode;

-- 1. Shared category catalogue with permanent immutable default 'General'.
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (
    length(glossary_private.canonical(name)) between 1 and 100
    and glossary_private.valid_field(name)
  ),
  notes text not null default '' check (glossary_private.valid_field(notes)),
  is_default boolean not null default false,
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  check (not (is_default and archived_at is not null)),
  check (not (is_default and glossary_private.fold(name, 'und') <> 'general'))
);
create unique index category_names
  on public.categories (glossary_private.fold(name, 'und'))
  where archived_at is null;
create unique index one_default_category
  on public.categories (is_default)
  where is_default = true;

insert into public.categories (id, name, notes, is_default)
values ('00000000-0000-4000-8000-000000000001'::uuid, 'General', '', true);

alter table public.categories enable row level security;
revoke all on public.categories from public, anon, authenticated;
grant select on public.categories to authenticated;
create policy member_read on public.categories
  for select to authenticated
  using ((select glossary_private.is_member()));

-- 2. Strict JSONB validator for 0..4 example sentences (bilingual or target_only,
-- max 4,000 Unicode code points per field, no empty/incomplete items, safe chars).
create function glossary_private.valid_examples(v jsonb) returns boolean
language plpgsql immutable strict set search_path = '' as $$
declare
  elem jsonb;
  mode_val text;
  key_count integer;
begin
  if jsonb_typeof(v) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(v) > 4 then
    return false;
  end if;
  for elem in select value from jsonb_array_elements(v) loop
    if jsonb_typeof(elem) is distinct from 'object' then
      return false;
    end if;
    mode_val := elem->>'mode';
    select count(*) into key_count from jsonb_object_keys(elem);
    if mode_val = 'bilingual' then
      if key_count <> 3
        or jsonb_typeof(elem->'source') is distinct from 'string'
        or jsonb_typeof(elem->'target') is distinct from 'string'
        or glossary_private.canonical(elem->>'source') = ''
        or glossary_private.canonical(elem->>'target') = ''
        or length(elem->>'source') > 4000
        or length(elem->>'target') > 4000
        or not glossary_private.valid_field(elem->>'source')
        or not glossary_private.valid_field(elem->>'target')
      then
        return false;
      end if;
    elsif mode_val = 'target_only' then
      if key_count <> 2
        or jsonb_typeof(elem->'target') is distinct from 'string'
        or glossary_private.canonical(elem->>'target') = ''
        or length(elem->>'target') > 4000
        or not glossary_private.valid_field(elem->>'target')
      then
        return false;
      end if;
    else
      return false;
    end if;
  end loop;
  return true;
end $$;
revoke all on function glossary_private.valid_examples(jsonb) from public, anon, authenticated;

-- 3. Extend glossary_entries without fabricating legacy POS or provenance.
alter table public.glossary_entries
  add column category_id uuid not null
    default '00000000-0000-4000-8000-000000000001'::uuid
    references public.categories(id),
  add column part_of_speech text null check (
    part_of_speech is null or part_of_speech in (
      'noun', 'verb', 'adjective', 'adverb', 'pronoun', 'preposition',
      'conjunction', 'interjection', 'phrase', 'abbreviation', 'proper_noun', 'other'
    )
  ),
  add column provenance text null check (
    provenance is null or provenance in ('customer_glossary', 'user_contribution')
  ),
  add column examples jsonb not null default '[]'::jsonb check (
    glossary_private.valid_examples(examples)
  ),
  add column created_by uuid null;

-- Backfill created_by strictly from existing server-recorded create history rows.
update public.glossary_entries e
set created_by = h.actor_id
from public.entry_history h
where h.entry_id = e.id
  and h.operation = 'create'
  and h.revision = 1
  and e.created_by is null;

-- Defense-in-depth immutability guard for creator attribution and creation timestamp.
create function glossary_private.guard_immutable_creator() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at then
    raise exception 'Creator metadata is immutable';
  end if;
  return new;
end $$;
revoke all on function glossary_private.guard_immutable_creator() from public, anon, authenticated;

create trigger glossary_entries_immutable_creator
  before update on public.glossary_entries
  for each row execute function glossary_private.guard_immutable_creator();

-- 4. Update active_identity to permit distinct Parts of Speech (homographs)
-- while preserving exact duplicate protection within the same POS (including NULL).
drop index public.active_identity;
create unique index active_identity on public.glossary_entries(
  account_id, source_locale, target_locale, product_id, part_of_speech,
  glossary_private.identity_hash(source), glossary_private.identity_hash(target),
  glossary_private.identity_hash(notes)
) nulls not distinct where archived_at is null;

create index active_category_lookup on public.glossary_entries (category_id)
  where archived_at is null;

-- 5. Update glossary_snapshot to include active categories and V2 entry fields.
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

-- 6. Update glossary_private.apply_change for categories, audited reassignment,
-- V2 term fields, immutable creator attribution and homograph-aware conflict checks.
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
  if kind is null or kind not in ('account','product','category','term') or action is null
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

-- 7. Update glossary_private.batch to preserve V2 term fields on move/restore and validate on create.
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
  if op <> 'create' and
     (select count(distinct (value->>'id')::uuid) from jsonb_array_elements(items)) <> jsonb_array_length(items)
    then raise exception 'Each batch entry must have a distinct ID'; end if;
  if filter_id is not null and not exists(select from public.products where id=filter_id and account_id=acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  if op='move' then
    select array_agg((value->>'id')::uuid order by ordinality) into pending
      from jsonb_array_elements(items) with ordinality;
  end if;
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
        or (input ? 'examples' and input->'examples' is not null and not glossary_private.valid_examples(input->'examples'))
        then raise exception 'Invalid batch'; end if;
      payload := input - 'id' - 'revision' - 'createdBy' - 'createdAt';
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

-- 8. Update glossary_records to expose archived categories and V2 history/trash fields.
create or replace function public.glossary_records(context jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  acct uuid := (context->>'accountId')::uuid;
  product uuid := (context->>'productId')::uuid;
  term uuid := (context->>'entryId')::uuid;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if context->>'catalog'='true' then
    return coalesce((select jsonb_agg(r order by r.at desc) from (
      select 'account' as kind,id,name as source,revision,archived_at as at from public.accounts where archived_at is not null
      union all
      select 'product',id,name,revision,archived_at from public.products where account_id=acct and archived_at is not null
      union all
      select 'category',id,name,revision,archived_at from public.categories where archived_at is not null
    ) r),'[]');
  end if;
  if term is not null then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'revision',h.revision,'operation',operation,'at',changed_at,'actor',actor_id,
      'source',snapshot->>'source','target',snapshot->>'target','notes',snapshot->>'notes',
      'scope',coalesce(p.name,'General'),
      'category',coalesce(c.name,'General'),
      'partOfSpeech',snapshot->>'part_of_speech',
      'provenance',snapshot->>'provenance',
      'examples',coalesce(snapshot->'examples','[]'::jsonb)
    ) order by h.revision desc)
      from public.entry_history h
      join public.glossary_entries e on e.id=h.entry_id
      left join public.products p on p.id=(snapshot->>'product_id')::uuid
      left join public.categories c on c.id=(snapshot->>'category_id')::uuid
      where e.id=term and e.account_id=acct and e.source_locale=context->>'sourceLocale'
      and e.target_locale=context->>'targetLocale' and (product is null or e.product_id is null or e.product_id=product)),'[]');
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',e.id,'revision',e.revision,'source',e.source,'target',e.target,'notes',e.notes,
    'productId',e.product_id,'categoryId',e.category_id,
    'scope',coalesce(p.name,'General'),'category',coalesce(c.name,'General'),
    'partOfSpeech',e.part_of_speech,'provenance',e.provenance,'examples',e.examples,
    'at',e.archived_at,
    'inactive',(p.archived_at is not null or c.archived_at is not null),
    'inactiveProduct',(p.archived_at is not null),
    'inactiveCategory',(c.archived_at is not null)
  ) order by e.archived_at desc)
    from public.glossary_entries e
    left join public.products p on p.id=e.product_id
    left join public.categories c on c.id=e.category_id
    where e.account_id=acct and e.source_locale=context->>'sourceLocale' and e.target_locale=context->>'targetLocale'
    and e.archived_at is not null and (product is null or e.product_id is null or e.product_id=product)),'[]');
end $$;
revoke all on function public.glossary_records(jsonb) from public, anon, authenticated;
grant execute on function public.glossary_records(jsonb) to authenticated;
commit;
