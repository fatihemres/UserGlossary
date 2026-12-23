-- User Glossary V2 / M2.4 — Role-Enforced V2 RPCs, Private Server-Side Admin
-- Helpers, and Legacy V1 Client Read/Write Cutover Gate.
--
-- Append-only migration preserving migrations 001-009, pg-safeupdate WHERE
-- predicates, empty search_path, creator immutability and least-privilege grants.
begin;
lock table public.glossary_state in exclusive mode;

-- 1. Caller profile & permissions RPC (allows active users with must_change_password=true
-- ONLY to inspect their own status so the UI can present the mandatory password-change gate).
create function public.glossary_me()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  m public.provisioned_members;
  grants jsonb;
begin
  if not glossary_private.is_authenticated_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  select * into strict m from public.provisioned_members where user_id = auth.uid();
  if m.role = 'translator' and not m.must_change_password then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', g.id,
      'accountId', g.account_id,
      'productId', g.product_id,
      'sourceLocale', g.source_locale,
      'targetLocale', g.target_locale
    ) order by g.account_id, g.product_id nulls first, g.source_locale nulls first, g.target_locale nulls first), '[]'::jsonb)
    into grants
    from public.member_grants g
    where g.user_id = auth.uid();
  else
    grants := '[]'::jsonb;
  end if;
  return jsonb_build_object(
    'userId', m.user_id,
    'displayName', m.display_name,
    'role', m.role,
    'mustChangePassword', m.must_change_password,
    'grants', grants
  );
end $$;
revoke all on function public.glossary_me() from public, anon, authenticated;
grant execute on function public.glossary_me() to authenticated;

-- 2. V2 Scoped Snapshot RPC (RLS-filtered + resolved contributor display names).
create function public.glossary_snapshot_v2(p_account uuid, p_source text, p_target text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  selected uuid;
  is_catalog_manager boolean;
begin
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  is_catalog_manager := glossary_private.can_manage_catalog();
  select id into selected from public.accounts where archived_at is null
    order by (id = p_account) desc, name, id limit 1;
  return jsonb_build_object(
    'accountId', selected,
    'accounts', coalesce((select jsonb_agg(a order by name, id) from public.accounts a where archived_at is null), '[]'),
    'products', coalesce((select jsonb_agg(p order by name, id) from public.products p where account_id = selected and archived_at is null), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'notes', c.notes, 'isDefault', c.is_default, 'revision', c.revision
    ) order by c.is_default desc, c.name, c.id) from public.categories c where c.archived_at is null), '[]'),
    'archivedCategories', case when is_catalog_manager then coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name
    ) order by c.name, c.id) from public.categories c where c.archived_at is not null), '[]') else '[]'::jsonb end,
    'languagePairs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'accountId', lp.account_id,
        'productId', lp.product_id,
        'sourceLocale', lp.source_locale,
        'targetLocale', lp.target_locale
      ) order by lp.source_locale, lp.target_locale, lp.product_id nulls first)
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
    ), '[]'),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'accountId', account_id, 'productId', product_id, 'categoryId', category_id,
      'sourceLocale', source_locale, 'targetLocale', target_locale, 'source', source, 'target', target,
      'partOfSpeech', part_of_speech, 'provenance', provenance, 'examples', examples, 'notes', notes,
      'revision', revision, 'createdAt', created_at, 'createdBy', created_by,
      'createdByName', glossary_private.actor_display_name(created_by),
      'updatedAt', updated_at, 'updatedBy', updated_by,
      'updatedByName', glossary_private.actor_display_name(updated_by)
    ) order by id) from public.glossary_entries
      where account_id = selected and source_locale = p_source and target_locale = p_target and archived_at is null), '[]'),
    'revision', (select revision from public.glossary_state),
    'changedAt', (select changed_at from public.glossary_state)
  );
end $$;
revoke all on function public.glossary_snapshot_v2(uuid, text, text) from public, anon, authenticated;
grant execute on function public.glossary_snapshot_v2(uuid, text, text) to authenticated;

-- 3. Private V2 RBAC-enforced single write helper & public wrapper.
create function glossary_private.apply_change_v2(kind text, action text, item jsonb, pending uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller_role text := glossary_private.caller_role();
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
  existing_entry public.glossary_entries;
  cat_row public.categories;
  affected integer;
begin
  if caller_role is null then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  if kind is null or kind not in ('account', 'product', 'category', 'language_pair', 'term')
    or action is null or action not in ('create', 'edit', 'archive', 'restore') then
    raise exception 'Invalid operation';
  end if;

  -- Enforce approved role matrix before acquiring locks or mutating data.
  if kind in ('account', 'product', 'category', 'language_pair') then
    if caller_role not in ('admin', 'project_manager') then
      raise insufficient_privilege using message = 'Insufficient permissions';
    end if;
  elsif caller_role = 'translator' then
    if action in ('archive', 'restore') then
      raise insufficient_privilege using message = 'Insufficient permissions';
    end if;
    if action = 'create' then
      if prov is distinct from 'user_contribution' then
        raise insufficient_privilege using message = 'Translators can only create User Glossary entries';
      end if;
      if not glossary_private.can_write_translator_scope(
        parent, product, item->>'sourceLocale', item->>'targetLocale'
      ) then
        raise insufficient_privilege using message = 'Insufficient permissions for this scope';
      end if;
    elsif action = 'edit' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and archived_at is null;
      if not found then
        raise exception 'Stale revision';
      end if;
      if existing_entry.created_by is distinct from auth.uid()
        or existing_entry.provenance is distinct from 'user_contribution' then
        raise insufficient_privilege using message = 'Translators can only edit their own User Glossary entries';
      end if;
      if (item ? 'provenance' and prov is distinct from 'user_contribution') then
        raise insufficient_privilege using message = 'Translators cannot designate Customer Glossary entries';
      end if;
      if not glossary_private.can_write_translator_scope(
        existing_entry.account_id, existing_entry.product_id,
        existing_entry.source_locale, existing_entry.target_locale
      ) or not glossary_private.can_write_translator_scope(
        parent, product, item->>'sourceLocale', item->>'targetLocale'
      ) then
        raise insufficient_privilege using message = 'Insufficient permissions for this scope';
      end if;
    end if;
  end if;

  select revision into strict version from public.glossary_state for update;
  stamp := clock_timestamp();
  if kind in ('account', 'product', 'category') and action in ('create', 'edit')
    and (length(item->>'name') > 100 or not glossary_private.valid_field(item->>'name')) then
    raise check_violation using message = 'Invalid catalog text';
  end if;

  if kind = 'account' then
    if action = 'archive' and (exists(select from public.products where account_id = row_id and archived_at is null)
      or exists(select from public.glossary_entries where account_id = row_id and archived_at is null))
      then raise exception 'Active dependents'; end if;
    if action = 'create' then
      insert into public.accounts(name, notes) values(title, note) returning id into row_id;
    else
      update public.accounts set name = case when action = 'edit' then title else name end,
        notes = case when action = 'edit' then note else notes end,
        archived_at = case when action = 'archive' then stamp end, updated_at = stamp, revision = revision + 1
        where id = row_id and revision = expected and (archived_at is not null) = (action = 'restore');
    end if;
  elsif kind = 'product' then
    if action <> 'create' then select account_id into parent from public.products where id = row_id; end if;
    if not exists(select from public.accounts where id = parent and archived_at is null) then raise exception 'Inactive account'; end if;
    if action = 'archive' and exists(select from public.glossary_entries where product_id = row_id and archived_at is null)
      then raise exception 'Active dependents'; end if;
    if action = 'create' then
      insert into public.products(account_id, name, notes) values(parent, title, note) returning id into row_id;
    else
      update public.products set name = case when action = 'edit' then title else name end,
        notes = case when action = 'edit' then note else notes end,
        archived_at = case when action = 'archive' then stamp end, updated_at = stamp, revision = revision + 1
        where id = row_id and revision = expected and (archived_at is not null) = (action = 'restore');
    end if;
  elsif kind = 'category' then
    if action = 'create' then
      if exists(
        select from public.categories
        where glossary_private.fold(name, 'und') = glossary_private.fold(title, 'und')
          and archived_at is not null
      ) then
        raise exception 'Archived category exists';
      end if;
      insert into public.categories(name, notes) values(title, note) returning id into row_id;
    else
      select * into cat_row from public.categories where id = row_id;
      if not found then raise exception 'Stale revision'; end if;
      if cat_row.is_default then raise exception 'Default category cannot be changed'; end if;
      if cat_row.revision is distinct from expected or (cat_row.archived_at is not null) <> (action = 'restore') then
        raise exception 'Stale revision';
      end if;
      if action = 'archive' and exists(select from public.glossary_entries where category_id = row_id and archived_at is null) then
        if coalesce(item->>'reassignToGeneral', 'false') <> 'true' then
          raise exception 'Active dependents';
        end if;
        for entry in
          update public.glossary_entries
          set category_id = default_cat, revision = revision + 1, updated_at = stamp, updated_by = auth.uid()
          where category_id = row_id and archived_at is null
          returning *
        loop
          insert into public.entry_history(entry_id, revision, operation, snapshot)
          values(entry.id, entry.revision, 'edit', to_jsonb(entry));
        end loop;
      end if;
      update public.categories set name = case when action = 'edit' then title else name end,
        notes = case when action = 'edit' then note else notes end,
        archived_at = case when action = 'archive' then stamp end, updated_at = stamp, revision = revision + 1
        where id = row_id and revision = expected and not is_default and (archived_at is not null) = (action = 'restore');
    end if;
  elsif kind = 'language_pair' then
    if action <> 'create' then raise exception 'Invalid operation'; end if;
    if not exists(select from public.accounts where id = parent and archived_at is null)
      or (product is not null and not exists(select from public.products where id = product and account_id = parent and archived_at is null))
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
    if action = 'create' then
      insert into public.glossary_entries(
        account_id, product_id, category_id, source_locale, target_locale,
        source, target, part_of_speech, provenance, examples, notes, created_by, updated_by
      )
      values(
        parent, product, cat_id, item->>'sourceLocale', item->>'targetLocale',
        item->>'source', item->>'target', pos, prov, ex, note, auth.uid(), auth.uid()
      )
      returning * into entry;
    elsif action = 'edit' then
      update public.glossary_entries
      set source = item->>'source',
          target = item->>'target',
          notes = note,
          product_id = product,
          category_id = case when item ? 'categoryId' then cat_id else category_id end,
          part_of_speech = case when item ? 'partOfSpeech' then pos else part_of_speech end,
          provenance = case when item ? 'provenance' then prov else provenance end,
          examples = case when item ? 'examples' then ex else examples end,
          revision = revision + 1,
          updated_at = stamp,
          updated_by = auth.uid()
      where id = row_id and revision = expected and archived_at is null and account_id = parent
        and source_locale = item->>'sourceLocale' and target_locale = item->>'targetLocale'
      returning * into entry;
    else
      update public.glossary_entries
      set archived_at = case when action = 'archive' then stamp end,
          revision = revision + 1,
          updated_at = stamp,
          updated_by = auth.uid()
      where id = row_id and revision = expected and (archived_at is not null) = (action = 'restore')
      returning * into entry;
    end if;
    if not found then raise exception 'Stale revision'; end if;
    row_id := entry.id;
    if not exists(select from public.accounts where id = entry.account_id and archived_at is null)
      or (entry.product_id is not null and not exists(select from public.products where id = entry.product_id and archived_at is null))
      then raise exception 'Inactive scope'; end if;
    if not exists(select from public.categories where id = entry.category_id and archived_at is null)
      then raise exception 'Inactive category'; end if;
    if action <> 'archive' then
      perform 1 from public.glossary_entries e
      where e.account_id = entry.account_id and e.id <> entry.id and e.id <> all(pending)
        and e.source_locale = entry.source_locale and e.target_locale = entry.target_locale
        and e.archived_at is null
        and (entry.product_id is null or e.product_id is null or e.product_id = entry.product_id)
        and (e.part_of_speech is not distinct from entry.part_of_speech
          or e.part_of_speech is null or entry.part_of_speech is null)
        and glossary_private.fold_key(e.source, e.source_locale) = glossary_private.fold_key(entry.source, entry.source_locale)
        and glossary_private.fold(e.source, e.source_locale) = glossary_private.fold(entry.source, entry.source_locale)
        and (glossary_private.canonical(e.target) <> glossary_private.canonical(entry.target)
          or glossary_private.canonical(e.notes) <> glossary_private.canonical(entry.notes))
        and ((item->>'reviewedRevision')::bigint is distinct from version
          or (glossary_private.canonical(e.notes) = '' and glossary_private.canonical(entry.notes) = ''))
      limit 1;
      if found then raise exception 'Review alternatives'; end if;
      insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
      values (entry.account_id, entry.product_id, entry.source_locale, entry.target_locale)
      on conflict do nothing;
    end if;
    insert into public.entry_history(entry_id, revision, operation, snapshot)
      values(entry.id, entry.revision, action, to_jsonb(entry));
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Stale revision'; end if;
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
  return row_id;
end $$;
revoke all on function glossary_private.apply_change_v2(text, text, jsonb, uuid[])
  from public, anon, authenticated;

create function glossary_private.mutate_v2(kind text, action text, item jsonb)
returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v2(kind, action, item, '{}'::uuid[])
$$;
revoke all on function glossary_private.mutate_v2(text, text, jsonb) from public, anon, authenticated;
grant execute on function glossary_private.mutate_v2(text, text, jsonb) to authenticated;

create function public.glossary_write_v2(kind text, action text, item jsonb)
returns uuid language sql security invoker set search_path = '' as $$
  select glossary_private.mutate_v2(kind, action, item)
$$;
revoke all on function public.glossary_write_v2(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.glossary_write_v2(text, text, jsonb) to authenticated;

-- 4. Private V2 RBAC-enforced batch helper & public wrapper (Admin & PM ONLY).
create function glossary_private.batch_v2(op text, context jsonb, items jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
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
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  if not glossary_private.can_manage_catalog() then
    raise insufficient_privilege using message = 'Insufficient permissions';
  end if;
  if op is null or op not in ('create', 'merge_customer', 'move', 'archive', 'restore')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 1000
    or octet_length(items::text) > 8388608 or (op = 'move' and not context ? 'destination')
    then raise exception 'Invalid batch'; end if;
  select revision into strict version from public.glossary_state for update;
  if version is distinct from (context->>'revision')::bigint then raise exception 'Stale revision'; end if;
  if op in ('move', 'archive', 'restore') and
     (select count(distinct (value->>'id')::uuid) from jsonb_array_elements(items)) <> jsonb_array_length(items)
    then raise exception 'Each batch entry must have a distinct ID'; end if;
  if op = 'merge_customer' then
    if exists (
      select 1 from jsonb_array_elements(items) elem
      where elem->>'mergeAction' is null or elem->>'mergeAction' not in ('create', 'update')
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
  if filter_id is not null and not exists(select from public.products where id = filter_id and account_id = acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  if op = 'move' then
    select array_agg((value->>'id')::uuid order by ordinality) into pending
      from jsonb_array_elements(items) with ordinality;
  end if;

  for input in
    select value from jsonb_array_elements(items) with ordinality
    order by
      case
        when op = 'merge_customer' and value->>'mergeAction' = 'update' then 0
        when op = 'merge_customer' then 1
        else 0
      end,
      case
        when op = 'create' or (op = 'merge_customer' and value->>'mergeAction' = 'create')
          then glossary_private.canonical(value->>'notes') <> ''
      end,
      ordinality
  loop
    if op = 'create' then
      if jsonb_typeof(input->'source') is distinct from 'string' or jsonb_typeof(input->'target') is distinct from 'string'
        or jsonb_typeof(input->'notes') is distinct from 'string' or not input ? 'productId'
        or greatest(length(input->>'source'), length(input->>'target'), length(input->>'notes')) > 16000
        or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
        or (input ? 'examples' and input->'examples' is not null and not glossary_private.valid_examples(input->'examples'))
        then raise exception 'Invalid batch'; end if;
      payload := input - 'id' - 'revision' - 'createdBy' - 'createdAt';
      if payload->>'accountId' is distinct from acct::text
        or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
        or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
      perform glossary_private.apply_change_v2('term', 'create',
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        '{}');
    elsif op = 'merge_customer' then
      merge_action := input->>'mergeAction';
      if jsonb_typeof(input->'source') is distinct from 'string'
        or jsonb_typeof(input->'target') is distinct from 'string'
        or (input ? 'notes' and jsonb_typeof(input->'notes') is distinct from 'string')
        or greatest(length(input->>'source'), length(input->>'target'), length(coalesce(input->>'notes', ''))) > 16000
        or (input ? 'examples' and input->'examples' is not null and not glossary_private.valid_examples(input->'examples'))
        then raise exception 'Invalid batch'; end if;
      if merge_action = 'update' then
        update_idx := update_idx + 1;
        select * into current_entry from public.glossary_entries
          where id = (input->>'id')::uuid and revision = (input->>'revision')::integer
            and archived_at is null
            and account_id = acct
            and source_locale = context->>'sourceLocale'
            and target_locale = context->>'targetLocale'
            and (filter_id is null or product_id is null or product_id = filter_id);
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
          'categoryId', case when input ? 'categoryId' and nullif(input->>'categoryId', '') is not null
                             then (input->>'categoryId')::uuid else current_entry.category_id end,
          'partOfSpeech', case when input ? 'partOfSpeech' and nullif(input->>'partOfSpeech', '') is not null
                               then input->>'partOfSpeech' else current_entry.part_of_speech end,
          'provenance', 'customer_glossary',
          'examples', case when input ? 'examples' and input->'examples' is not null
                           then input->'examples' else current_entry.examples end,
          'notes', case when input ? 'notes' and input->'notes' is not null
                        then input->>'notes' else current_entry.notes end
        );
        perform glossary_private.apply_change_v2('term', 'edit',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          pending[update_idx + 1:]);
      else
        if not input ? 'productId'
          or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
          then raise exception 'Invalid batch'; end if;
        payload := (input - 'id' - 'revision' - 'createdBy' - 'createdAt' - 'mergeAction')
          || jsonb_build_object('provenance', 'customer_glossary');
        if payload->>'accountId' is distinct from acct::text
          or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
          or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
        perform glossary_private.apply_change_v2('term', 'create',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          '{}');
      end if;
    else
      select * into current_entry from public.glossary_entries
        where id = (input->>'id')::uuid and revision = (input->>'revision')::integer
        and account_id = acct and source_locale = context->>'sourceLocale' and target_locale = context->>'targetLocale'
        and (filter_id is null or product_id is null or product_id = filter_id);
      if not found then raise exception 'Stale revision'; end if;
      payload := jsonb_build_object(
        'id', current_entry.id, 'revision', current_entry.revision,
        'accountId', acct, 'sourceLocale', current_entry.source_locale, 'targetLocale', current_entry.target_locale,
        'source', current_entry.source, 'target', current_entry.target, 'notes', current_entry.notes,
        'productId', dest, 'categoryId', current_entry.category_id, 'partOfSpeech', current_entry.part_of_speech,
        'provenance', current_entry.provenance, 'examples', current_entry.examples
      );
      perform glossary_private.apply_change_v2('term', case when op = 'move' then 'edit' else op end,
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        pending[n + 2:]);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function glossary_private.batch_v2(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function glossary_private.batch_v2(text, jsonb, jsonb) to authenticated;

create function public.glossary_batch_v2(op text, context jsonb, items jsonb)
returns integer language sql security invoker set search_path = '' as $$
  select glossary_private.batch_v2(op, context, items)
$$;
revoke all on function public.glossary_batch_v2(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.glossary_batch_v2(text, jsonb, jsonb) to authenticated;

-- 5. V2 Records RPC (History strictly RLS-scoped with display names; Recycle Bin Admin & PM ONLY).
create function public.glossary_records_v2(context jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  acct uuid := (context->>'accountId')::uuid;
  product uuid := (context->>'productId')::uuid;
  term uuid := (context->>'entryId')::uuid;
begin
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  if term is not null then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'revision', h.revision, 'operation', operation, 'at', changed_at,
      'actor', actor_id,
      'actorName', glossary_private.actor_display_name(actor_id),
      'source', snapshot->>'source', 'target', snapshot->>'target', 'notes', snapshot->>'notes',
      'scope', coalesce(p.name, 'General'),
      'category', coalesce(c.name, 'General'),
      'partOfSpeech', snapshot->>'part_of_speech',
      'provenance', snapshot->>'provenance',
      'examples', coalesce(snapshot->'examples', '[]'::jsonb)
    ) order by h.revision desc)
      from public.entry_history h
      join public.glossary_entries e on e.id = h.entry_id
      left join public.products p on p.id = (snapshot->>'product_id')::uuid
      left join public.categories c on c.id = (snapshot->>'category_id')::uuid
      where e.id = term and e.account_id = acct and e.source_locale = context->>'sourceLocale'
      and e.target_locale = context->>'targetLocale' and (product is null or e.product_id is null or e.product_id = product)), '[]');
  end if;

  if not glossary_private.can_manage_catalog() then
    raise insufficient_privilege using message = 'Insufficient permissions';
  end if;

  if context->>'catalog' = 'true' then
    return coalesce((select jsonb_agg(r order by r.at desc) from (
      select 'account' as kind, id, name as source, revision, archived_at as at from public.accounts where archived_at is not null
      union all
      select 'product', id, name, revision, archived_at from public.products where account_id = acct and archived_at is not null
      union all
      select 'category', id, name, revision, archived_at from public.categories where archived_at is not null
    ) r), '[]');
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', e.id, 'revision', e.revision, 'source', e.source, 'target', e.target, 'notes', e.notes,
    'productId', e.product_id, 'categoryId', e.category_id,
    'scope', coalesce(p.name, 'General'), 'category', coalesce(c.name, 'General'),
    'partOfSpeech', e.part_of_speech, 'provenance', e.provenance, 'examples', e.examples,
    'at', e.archived_at,
    'inactive', (p.archived_at is not null or c.archived_at is not null),
    'inactiveProduct', (p.archived_at is not null),
    'inactiveCategory', (c.archived_at is not null)
  ) order by e.archived_at desc)
    from public.glossary_entries e
    left join public.products p on p.id = e.product_id
    left join public.categories c on c.id = e.category_id
    where e.account_id = acct and e.source_locale = context->>'sourceLocale' and e.target_locale = context->>'targetLocale'
    and e.archived_at is not null and (product is null or e.product_id is null or e.product_id = product)), '[]');
end $$;
revoke all on function public.glossary_records_v2(jsonb) from public, anon, authenticated;
grant execute on function public.glossary_records_v2(jsonb) to authenticated;

-- 6. Private server-side user administration helpers (revoked from public, anon, authenticated;
-- invoked ONLY by the server-side admin-users Edge Function / service_role).
create function glossary_private.admin_upsert_member(
  p_actor uuid,
  p_user_id uuid,
  p_display_name text,
  p_role text,
  p_must_change boolean,
  p_grants jsonb,
  p_action text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  g jsonb;
  clean_name text := glossary_private.canonical(p_display_name);
  stamp timestamptz := clock_timestamp();
  grant_count integer := 0;
begin
  if p_role not in ('admin', 'project_manager', 'translator') then
    raise exception 'Invalid role';
  end if;
  if length(clean_name) not between 1 and 120 or not glossary_private.valid_field(clean_name) then
    raise check_violation using message = 'Invalid display name';
  end if;
  if p_action not in ('create_user', 'update_user') then
    raise exception 'Invalid audit action';
  end if;
  if p_grants is not null and jsonb_typeof(p_grants) is distinct from 'array' then
    raise exception 'Invalid grants';
  end if;
  if p_grants is not null and jsonb_array_length(p_grants) > 100 then
    raise exception 'Too many scope grants';
  end if;

  if p_action = 'create_user' then
    insert into public.provisioned_members(
      user_id, active, role, display_name, must_change_password, suspended_at, created_at, updated_at
    )
    values (p_user_id, true, p_role, clean_name, coalesce(p_must_change, true), null, stamp, stamp);
  else
    update public.provisioned_members
    set role = p_role,
        display_name = clean_name,
        updated_at = stamp
    where user_id = p_user_id;
    if not found then
      raise exception 'User not found';
    end if;
  end if;

  delete from public.member_grants where user_id = p_user_id;
  if p_role = 'translator' and p_grants is not null then
    for g in select value from jsonb_array_elements(p_grants) loop
      insert into public.member_grants(
        user_id, account_id, product_id, source_locale, target_locale, created_by
      )
      values (
        p_user_id,
        (g->>'accountId')::uuid,
        nullif(g->>'productId', '')::uuid,
        nullif(g->>'sourceLocale', ''),
        nullif(g->>'targetLocale', ''),
        p_actor
      )
      on conflict do nothing;
      grant_count := grant_count + 1;
    end loop;
  end if;

  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (
    p_actor,
    p_user_id,
    p_action,
    jsonb_build_object(
      'displayName', clean_name,
      'role', p_role,
      'grantCount', case when p_role = 'translator' then grant_count else 0 end
    ),
    stamp
  );
end $$;
revoke all on function glossary_private.admin_upsert_member(uuid, uuid, text, text, boolean, jsonb, text)
  from public, anon, authenticated;

create function glossary_private.admin_set_status(
  p_actor uuid,
  p_user_id uuid,
  p_active boolean,
  p_details jsonb default '{}'::jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  if not p_active and p_actor = p_user_id then
    raise exception 'Administrators cannot suspend their own active account';
  end if;
  update public.provisioned_members
  set active = p_active,
      suspended_at = case when p_active then null else stamp end,
      updated_at = stamp
  where user_id = p_user_id;
  if not found then
    raise exception 'User not found';
  end if;
  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (
    p_actor,
    p_user_id,
    case when p_active then 'reactivate_user' else 'suspend_user' end,
    coalesce(p_details, '{}'::jsonb),
    stamp
  );
end $$;
revoke all on function glossary_private.admin_set_status(uuid, uuid, boolean, jsonb)
  from public, anon, authenticated;

create function glossary_private.admin_mark_password_reset(
  p_actor uuid,
  p_user_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  update public.provisioned_members
  set must_change_password = true,
      updated_at = stamp
  where user_id = p_user_id;
  if not found then
    raise exception 'User not found';
  end if;
  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (
    p_actor,
    p_user_id,
    'reset_password',
    jsonb_build_object('mustChangePassword', true, 'sessionsRevoked', true),
    stamp
  );
end $$;
revoke all on function glossary_private.admin_mark_password_reset(uuid, uuid)
  from public, anon, authenticated;

-- Called exclusively server-side AFTER GoTrue password update succeeds!
create function glossary_private.complete_password_change(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  update public.provisioned_members
  set must_change_password = false,
      updated_at = stamp
  where user_id = p_user_id and active = true;
  if not found then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (p_user_id, p_user_id, 'complete_password_change', '{}'::jsonb, stamp);
end $$;
revoke all on function glossary_private.complete_password_change(uuid)
  from public, anon, authenticated;

-- Narrow service_role-only wrappers for the server-side admin-users Edge Function.
-- Strictly revoked from public, anon and authenticated (zero direct browser access).
create function public.admin_upsert_member(
  p_actor uuid, p_user_id uuid, p_display_name text, p_role text,
  p_must_change boolean, p_grants jsonb, p_action text
) returns void language sql security invoker set search_path = '' as $$
  select glossary_private.admin_upsert_member(
    p_actor, p_user_id, p_display_name, p_role, p_must_change, p_grants, p_action
  )
$$;
create function public.admin_set_status(
  p_actor uuid, p_user_id uuid, p_active boolean, p_details jsonb default '{}'::jsonb
) returns void language sql security invoker set search_path = '' as $$
  select glossary_private.admin_set_status(p_actor, p_user_id, p_active, p_details)
$$;
create function public.admin_mark_password_reset(p_actor uuid, p_user_id uuid)
returns void language sql security invoker set search_path = '' as $$
  select glossary_private.admin_mark_password_reset(p_actor, p_user_id)
$$;
create function public.admin_complete_password_change(p_user_id uuid)
returns void language sql security invoker set search_path = '' as $$
  select glossary_private.complete_password_change(p_user_id)
$$;
revoke all on function
  public.admin_upsert_member(uuid, uuid, text, text, boolean, jsonb, text),
  public.admin_set_status(uuid, uuid, boolean, jsonb),
  public.admin_mark_password_reset(uuid, uuid),
  public.admin_complete_password_change(uuid)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant usage on schema glossary_private to service_role;
    grant execute on function
      glossary_private.admin_upsert_member(uuid, uuid, text, text, boolean, jsonb, text),
      glossary_private.admin_set_status(uuid, uuid, boolean, jsonb),
      glossary_private.admin_mark_password_reset(uuid, uuid),
      glossary_private.complete_password_change(uuid),
      public.admin_upsert_member(uuid, uuid, text, text, boolean, jsonb, text),
      public.admin_set_status(uuid, uuid, boolean, jsonb),
      public.admin_mark_password_reset(uuid, uuid),
      public.admin_complete_password_change(uuid)
      to service_role;
  end if;
end $$;

-- 7. Legacy V1 Client Cutover Gate: disable legacy V1 read and write RPCs so
-- outdated V1 clients and service workers can never bypass V2 RBAC or corrupt V2 metadata.
create or replace function public.glossary_snapshot(p_account uuid, p_source text, p_target text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  raise insufficient_privilege using message = 'Client upgrade required. Close all tabs and reopen User Glossary.';
end $$;

create or replace function public.glossary_write(kind text, action text, item jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
begin
  raise insufficient_privilege using message = 'Client upgrade required. Close all tabs and reopen User Glossary.';
end $$;

create or replace function public.glossary_batch(op text, context jsonb, items jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
begin
  raise insufficient_privilege using message = 'Client upgrade required. Close all tabs and reopen User Glossary.';
end $$;

create or replace function public.glossary_records(context jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  raise insufficient_privilege using message = 'Client upgrade required. Close all tabs and reopen User Glossary.';
end $$;

-- Lock down legacy private helpers too so nothing can bypass mutate_v2 / batch_v2.
revoke all on function glossary_private.mutate(text, text, jsonb)
  from public, anon, authenticated;
revoke all on function glossary_private.apply_change(text, text, jsonb, uuid[])
  from public, anon, authenticated;
revoke all on function glossary_private.batch(text, jsonb, jsonb)
  from public, anon, authenticated;

commit;
