-- Fresh Supabase database, PostgreSQL 17, UTF-8 and ICU. Run as postgres.
begin;
create schema glossary_private;
revoke all on schema glossary_private from public, anon, authenticated;
grant usage on schema glossary_private to authenticated;

create table public.provisioned_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active boolean not null default true
);
alter table public.provisioned_members enable row level security;
revoke all on public.provisioned_members from public, anon, authenticated;

create function glossary_private.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and coalesce(auth.jwt()->>'is_anonymous','false') = 'false'
    and exists (select from public.provisioned_members where user_id=auth.uid() and active)
$$;

-- Same trim set as JavaScript String.trim. Only comparisons are normalized.
create function glossary_private.canonical(value text) returns text
language sql immutable strict set search_path = '' as $$
  select normalize(btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), NFC)
$$;
create function glossary_private.identity_hash(value text) returns bytea
language sql immutable strict set search_path = '' as $$
  select sha256(convert_to(glossary_private.canonical(value),'UTF8'))
$$;
create function glossary_private.fold(value text, locale text) returns text
language sql immutable strict set search_path = '' as $$
  select case when split_part(locale,'-',1) in ('tr','az')
    then lower(glossary_private.canonical(value) collate pg_catalog."tr-x-icu") collate pg_catalog."C"
    when split_part(locale,'-',1) = 'lt'
    then lower(glossary_private.canonical(value) collate pg_catalog."lt-x-icu") collate pg_catalog."C"
    else lower(glossary_private.canonical(value) collate pg_catalog."und-x-icu") collate pg_catalog."C" end
$$;

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(glossary_private.canonical(name)) between 1 and 100),
  notes text not null default '',
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index account_names on public.accounts(glossary_private.fold(name,'und')) where archived_at is null;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts,
  name text not null check (length(glossary_private.canonical(name)) between 1 and 100
    and glossary_private.fold(name,'und') not in ('all','general')),
  notes text not null default '',
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique(account_id,id)
);
create unique index product_names on public.products(account_id,glossary_private.fold(name,'und')) where archived_at is null;

create table public.glossary_entries (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts,
  product_id uuid,
  foreign key (account_id,product_id) references public.products(account_id,id),
  source_locale text not null check (source_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'),
  target_locale text not null check (target_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'),
  check (source_locale <> target_locale),
  source text not null check (glossary_private.canonical(source)<>''),
  target text not null check (glossary_private.canonical(target)<>''),
  notes text not null default '',
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid not null default auth.uid(),
  archived_at timestamptz
);
-- Fixed-size comparison keys avoid btree size failures on long multilingual notes.
create unique index active_identity on public.glossary_entries(
  account_id,source_locale,target_locale,product_id,
  glossary_private.identity_hash(source),glossary_private.identity_hash(target),
  glossary_private.identity_hash(notes)
) nulls not distinct where archived_at is null;

create table public.entry_history (
  entry_id uuid not null references public.glossary_entries,
  revision integer not null,
  operation text not null check (operation in ('create','edit','archive','restore')),
  snapshot jsonb not null,
  changed_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null default auth.uid(),
  primary key(entry_id, revision)
);
create table public.glossary_state (
  singleton boolean primary key default true check(singleton),
  revision bigint not null default 0,
  changed_at timestamptz not null default now()
);
insert into public.glossary_state default values;

-- Reads use RLS. No direct client DML, even with permissive default grants.
do $$
declare t text;
begin
  foreach t in array array['accounts','products','glossary_entries','entry_history','glossary_state'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy member_read on public.%I for select to authenticated using ((select glossary_private.is_member()))', t);
  end loop;
end $$;

-- One stable statement snapshot, one scalar response, no REST row limit.
create function public.glossary_snapshot(p_account uuid, p_source text, p_target text)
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
    'entries',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'accountId',account_id,'productId',product_id,'sourceLocale',source_locale,
      'targetLocale',target_locale,'source',source,'target',target,'notes',notes,'revision',revision
    ) order by id) from public.glossary_entries
      where account_id=selected and source_locale=p_source and target_locale=p_target and archived_at is null),'[]'),
    'revision',(select revision from public.glossary_state),
    'changedAt',(select changed_at from public.glossary_state)
  );
end $$;

-- One brief write transaction at a time for a small shared dictionary. The
-- counter lock orders parent archives, child writes and alternative checks.
create function glossary_private.mutate(kind text, action text, item jsonb)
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
    if action<>'archive' and exists(
      select from public.glossary_entries e where e.account_id=entry.account_id and e.id<>entry.id
      and e.source_locale=entry.source_locale and e.target_locale=entry.target_locale and e.archived_at is null
      and (entry.product_id is null or e.product_id is null or e.product_id=entry.product_id)
      and glossary_private.fold(e.source,e.source_locale)=glossary_private.fold(entry.source,entry.source_locale)
      and (glossary_private.canonical(e.target)<>glossary_private.canonical(entry.target)
        or glossary_private.canonical(e.notes)<>glossary_private.canonical(entry.notes))
    ) then
      if (item->>'reviewedRevision')::bigint is distinct from version
        or (action<>'edit' and glossary_private.canonical(entry.notes)='')
        then raise exception 'Review alternatives'; end if;
    end if;
    insert into public.entry_history(entry_id,revision,operation,snapshot)
      values(entry.id,entry.revision,action,to_jsonb(entry));
  end if;
  get diagnostics affected = row_count;
  if affected<>1 then raise exception 'Stale revision'; end if;
  update public.glossary_state set revision=revision+1,changed_at=stamp;
  return row_id;
end $$;

create function public.glossary_write(kind text, action text, item jsonb)
returns uuid language sql security invoker set search_path = '' as $$
  select glossary_private.mutate(kind,action,item)
$$;
revoke all on all functions in schema glossary_private from public, anon, authenticated;
grant execute on function glossary_private.is_member(), glossary_private.mutate(text,text,jsonb) to authenticated;
revoke all on function public.glossary_snapshot(uuid,text,text), public.glossary_write(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.glossary_snapshot(uuid,text,text), public.glossary_write(text,text,jsonb) to authenticated;
commit;
