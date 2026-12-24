-- User Glossary V2 / M2.5 — Batch Import & Audit Performance Optimization
--
-- Eliminates redundant per-row queries inside glossary_private.batch_v2 so 500-row
-- chunks (up to 25,000-row imports and Customer Glossary merges) stay well below
-- Supabase Free's 8-second authenticated statement_timeout without weakening any
-- RBAC, session revocation, conflict detection, or audit integrity guarantee.
--
-- Append-only migration preserving migrations 001-013, pg-safeupdate WHERE
-- predicates, empty search_path, creator immutability, and legacy V1 RPC rejection.
begin;
lock table public.glossary_state in exclusive mode;

-- 1. Short-circuit enrich_term_snapshot when all three catalog names are already embedded.
create or replace function glossary_private.enrich_term_snapshot(p_snap jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_acct_id uuid;
  v_prod_id uuid;
  v_cat_id uuid;
  v_acct_name text;
  v_prod_name text;
  v_cat_name text;
begin
  if p_snap is null then
    return null;
  end if;
  if nullif(p_snap->>'account_name', '') is not null
    and nullif(p_snap->>'product_name', '') is not null
    and nullif(p_snap->>'category_name', '') is not null then
    return p_snap;
  end if;

  v_acct_id := nullif(p_snap->>'account_id', '')::uuid;
  v_prod_id := nullif(p_snap->>'product_id', '')::uuid;
  v_cat_id := nullif(p_snap->>'category_id', '')::uuid;

  if nullif(p_snap->>'account_name', '') is null and v_acct_id is not null then
    select name into v_acct_name from public.accounts where id = v_acct_id;
  end if;
  if nullif(p_snap->>'product_name', '') is null then
    if v_prod_id is not null then
      select name into v_prod_name from public.products where id = v_prod_id;
    else
      v_prod_name := 'All';
    end if;
  end if;
  if nullif(p_snap->>'category_name', '') is null then
    if v_cat_id is not null then
      select name into v_cat_name from public.categories where id = v_cat_id;
    else
      v_cat_name := 'General';
    end if;
  end if;

  return p_snap || jsonb_build_object(
    'account_name', coalesce(nullif(p_snap->>'account_name', ''), v_acct_name, 'Account'),
    'product_name', coalesce(nullif(p_snap->>'product_name', ''), v_prod_name, 'All'),
    'category_name', coalesce(nullif(p_snap->>'category_name', ''), v_cat_name, 'General')
  );
end $$;
revoke all on function glossary_private.enrich_term_snapshot(jsonb) from public, anon, authenticated;

-- 2. Optimized apply_change_v5 supporting pre-verified batch role, locked revision,
--    inline catalog name resolution, and deduplicated batch state/language-pair updates.
create function glossary_private.apply_change_v5(
  kind text,
  action text,
  item jsonb,
  pending uuid[],
  via_batch text default null,
  op_source text default 'single',
  p_batch_id uuid default null,
  p_batch_role text default null,
  p_batch_version bigint default null,
  p_skip_pair_upsert boolean default false,
  p_cached_acct_name text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c_role text := coalesce(p_batch_role, glossary_private.caller_role());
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
  before_json jsonb := null;
  after_json jsonb := null;
  cat_row public.categories;
  cat_batch_id uuid;
  affected integer;
  edit_perm text;
  v_acct_name text;
  v_prod_name text;
  v_cat_name text;
begin
  if c_role is null then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  if kind is null or kind not in ('account', 'product', 'category', 'language_pair', 'term')
    or action is null or action not in ('create', 'edit', 'archive', 'restore', 'permanent_delete') then
    raise exception 'Invalid operation';
  end if;
  if action = 'permanent_delete' and kind <> 'term' then
    raise exception 'Invalid operation';
  end if;

  -- Enforce granular permissions before acquiring locks or mutating data.
  -- Admin fast-path skips redundant per-row scope lookups while still validating
  -- explicit confirmation flags, non-customer merge guards, and stale revisions.
  if kind = 'account' then
    if c_role <> 'admin' and not glossary_private.has_global_permission('manageAccounts') then
      raise insufficient_privilege using message = 'Insufficient permissions to manage accounts';
    end if;
  elsif kind = 'product' then
    if action <> 'create' then
      select account_id into parent from public.products where id = row_id;
    end if;
    if parent is null or (c_role <> 'admin' and not glossary_private.can_manage_products(parent)) then
      raise insufficient_privilege using message = 'Insufficient permissions to manage products in this account';
    end if;
  elsif kind = 'category' then
    if c_role <> 'admin' and not glossary_private.has_global_permission('manageCategories') then
      raise insufficient_privilege using message = 'Insufficient permissions to manage categories';
    end if;
    if action = 'archive' and coalesce(item->>'reassignToGeneral', 'false') = 'true'
      and c_role not in ('admin', 'project_manager') then
      raise insufficient_privilege using message = 'Insufficient permissions to reassign terms across accounts';
    end if;
  elsif kind = 'language_pair' then
    if action <> 'create' then raise exception 'Invalid operation'; end if;
    if c_role <> 'admin' and not (
      glossary_private.has_scope_permission('manageLanguagePairs', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
      or (
        glossary_private.has_global_permission('manageLanguagePairs')
        and glossary_private.can_read_account(parent)
        and (product is null or glossary_private.can_read_product(parent, product))
      )
    ) then
      raise insufficient_privilege using message = 'Insufficient permissions to manage language pairs in this scope';
    end if;
  else
    if action = 'permanent_delete' then
      if c_role is distinct from 'admin' then
        raise insufficient_privilege using message = 'Only administrators can permanently delete entries';
      end if;
      if coalesce(item->>'confirmPermanentDelete', 'false') <> 'true' then
        raise exception 'Explicit confirmation is required for permanent deletion';
      end if;
    elsif action = 'create' then
      if via_batch = 'merge_customer' then
        if prov is distinct from 'customer_glossary'
          or (c_role <> 'admin' and not glossary_private.has_scope_permission('mergeCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')) then
          raise insufficient_privilege using message = 'Insufficient permissions to merge Customer Glossary imports in this scope';
        end if;
      elsif via_batch = 'import_create' then
        if c_role <> 'admin' then
          if prov = 'customer_glossary' then
            if not glossary_private.has_scope_permission('importCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
              raise insufficient_privilege using message = 'Insufficient permissions to import Customer Glossary entries in this scope';
            end if;
          else
            if not glossary_private.has_scope_permission('importUserGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
              raise insufficient_privilege using message = 'Insufficient permissions to import User Glossary entries in this scope';
            end if;
          end if;
        end if;
      else
        if c_role <> 'admin' then
          if prov = 'customer_glossary' then
            if not glossary_private.has_scope_permission('createCustomerEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
              raise insufficient_privilege using message = 'Insufficient permissions to create Customer Glossary entries in this scope';
            end if;
          elsif prov = 'user_contribution' then
            if not glossary_private.has_scope_permission('createUserEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
              raise insufficient_privilege using message = 'Insufficient permissions to create User Glossary entries in this scope';
            end if;
          else
            if not glossary_private.has_scope_permission('createUserEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
              raise insufficient_privilege using message = 'Insufficient permissions for this scope';
            end if;
          end if;
        end if;
      end if;
    elsif action = 'edit' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and archived_at is null;
      if not found then
        raise exception 'Stale revision';
      end if;
      before_json := to_jsonb(existing_entry);

      if via_batch = 'merge_customer' then
        if existing_entry.provenance is distinct from 'customer_glossary' then
          raise exception 'Cannot overwrite non-customer glossary entry';
        end if;
        if c_role <> 'admin' and (
          not glossary_private.has_scope_permission('mergeCustomerGlossary', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
          or not glossary_private.has_scope_permission('mergeCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
        ) then
          raise insufficient_privilege using message = 'Insufficient permissions to merge Customer Glossary imports in this scope';
        end if;
      elsif c_role <> 'admin' then
        if existing_entry.provenance = 'customer_glossary' then
          edit_perm := 'editCustomerEntry';
        elsif existing_entry.created_by = auth.uid() and existing_entry.provenance = 'user_contribution' then
          edit_perm := 'editOwnEntry';
        else
          edit_perm := 'editOtherEntry';
        end if;

        if not (
          (
            glossary_private.has_scope_permission(edit_perm, existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
            and glossary_private.has_scope_permission(edit_perm, parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
          )
          or (
            edit_perm = 'editOwnEntry'
            and glossary_private.has_scope_permission('editOtherEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
            and glossary_private.has_scope_permission('editOtherEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
          )
        ) then
          if existing_entry.provenance = 'customer_glossary' then
            raise insufficient_privilege using message = 'Insufficient permissions to edit Customer Glossary entries in this scope';
          elsif existing_entry.created_by is distinct from auth.uid() then
            raise insufficient_privilege using message = 'Insufficient permissions to edit other users'' entries in this scope';
          else
            raise insufficient_privilege using message = 'Insufficient permissions to edit entries in this scope';
          end if;
        end if;

        if item ? 'provenance' and prov = 'customer_glossary'
          and existing_entry.provenance is distinct from 'customer_glossary' then
          if not (
            glossary_private.has_scope_permission('createCustomerEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
            and glossary_private.has_scope_permission('editCustomerEntry', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write')
          ) then
            raise insufficient_privilege using message = 'Insufficient permissions to designate Customer Glossary entries in this scope';
          end if;
        end if;
      end if;
    elsif action = 'archive' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and archived_at is null;
      if not found then
        raise exception 'Stale revision';
      end if;
      before_json := to_jsonb(existing_entry);
      if c_role <> 'admin' then
        if existing_entry.created_by = auth.uid() and existing_entry.provenance = 'user_contribution' then
          if not (
            glossary_private.has_scope_permission('softDeleteOwnEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
            or glossary_private.has_scope_permission('softDeleteOtherEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
          ) then
            raise insufficient_privilege using message = 'Insufficient permissions to soft-delete entries in this scope';
          end if;
        else
          if not glossary_private.has_scope_permission('softDeleteOtherEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write') then
            raise insufficient_privilege using message = 'Insufficient permissions to soft-delete other users'' or Customer Glossary entries in this scope';
          end if;
        end if;
      end if;
    elsif action = 'restore' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and archived_at is not null;
      if not found then
        raise exception 'Stale revision';
      end if;
      before_json := to_jsonb(existing_entry);
      if c_role <> 'admin' and not glossary_private.has_scope_permission('restoreArchivedEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'read') then
        raise insufficient_privilege using message = 'Insufficient permissions to restore archived entries in this scope';
      end if;
    end if;
  end if;

  if p_batch_version is null then
    select revision into strict version from public.glossary_state for update;
  else
    version := p_batch_version;
  end if;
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
        cat_batch_id := coalesce(p_batch_id, gen_random_uuid());
        for existing_entry in
          select * from public.glossary_entries where category_id = row_id and archived_at is null
        loop
          update public.glossary_entries
          set category_id = default_cat, revision = revision + 1, updated_at = stamp, updated_by = auth.uid()
          where id = existing_entry.id
          returning * into entry;
          insert into public.entry_history(entry_id, revision, operation, snapshot)
          values(entry.id, entry.revision, 'edit', to_jsonb(entry));
          perform glossary_private.record_term_audit_v2(
            'edit', auth.uid(), to_jsonb(existing_entry), to_jsonb(entry), stamp, 'category_reassign', cat_batch_id
          );
        end loop;
      end if;
      update public.categories set name = case when action = 'edit' then title else name end,
        notes = case when action = 'edit' then note else notes end,
        archived_at = case when action = 'archive' then stamp end, updated_at = stamp, revision = revision + 1
        where id = row_id and revision = expected and not is_default and (archived_at is not null) = (action = 'restore');
    end if;
  elsif kind = 'language_pair' then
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
    if action = 'permanent_delete' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and revision = expected and archived_at is not null;
      if not found then raise exception 'Stale revision'; end if;
      before_json := to_jsonb(existing_entry);
      insert into public.entry_history(entry_id, revision, operation, snapshot, changed_at, actor_id)
      values (existing_entry.id, existing_entry.revision + 1, 'permanent_delete', before_json, stamp, auth.uid());
      perform glossary_private.record_term_audit_v2(
        'permanent_delete', auth.uid(), before_json, null, stamp, coalesce(op_source, 'single'), p_batch_id
      );
      delete from public.glossary_entries
      where id = row_id and revision = expected and archived_at is not null;
      get diagnostics affected = row_count;
      if affected <> 1 then raise exception 'Stale revision'; end if;
      if p_batch_version is null then
        update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
      end if;
      return row_id;
    elsif action = 'create' then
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

    -- Inline catalog existence & name resolution (reused directly for enriched audit snapshots).
    if p_cached_acct_name is not null then
      v_acct_name := p_cached_acct_name;
    else
      select name into v_acct_name from public.accounts where id = entry.account_id and archived_at is null;
      if not found then raise exception 'Inactive scope'; end if;
    end if;
    if entry.product_id is not null then
      select name into v_prod_name from public.products where id = entry.product_id and archived_at is null;
      if not found then raise exception 'Inactive scope'; end if;
    else
      v_prod_name := 'All';
    end if;
    select name into v_cat_name from public.categories where id = entry.category_id and archived_at is null;
    if not found then raise exception 'Inactive category'; end if;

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
      if not p_skip_pair_upsert then
        insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
        values (entry.account_id, entry.product_id, entry.source_locale, entry.target_locale)
        on conflict do nothing;
      end if;
    end if;

    after_json := to_jsonb(entry);
    insert into public.entry_history(entry_id, revision, operation, snapshot)
      values(entry.id, entry.revision, action, after_json);

    after_json := after_json || jsonb_build_object(
      'account_name', coalesce(v_acct_name, 'Account'),
      'product_name', coalesce(v_prod_name, 'All'),
      'category_name', coalesce(v_cat_name, 'General')
    );
    if before_json is not null then
      before_json := before_json || jsonb_build_object(
        'account_name', coalesce(v_acct_name, 'Account')
      );
      if existing_entry.product_id is not distinct from entry.product_id then
        before_json := before_json || jsonb_build_object('product_name', coalesce(v_prod_name, 'All'));
      end if;
      if existing_entry.category_id is not distinct from entry.category_id then
        before_json := before_json || jsonb_build_object('category_name', coalesce(v_cat_name, 'General'));
      end if;
    end if;

    perform glossary_private.record_term_audit_v2(
      action, auth.uid(), before_json, after_json, stamp, coalesce(op_source, 'single'), p_batch_id
    );
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Stale revision'; end if;
  if p_batch_version is null then
    update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
  end if;
  return row_id;
end $$;
revoke all on function glossary_private.apply_change_v5(
  text, text, jsonb, uuid[], text, text, uuid, text, bigint, boolean, text
) from public, anon, authenticated;

-- Keep apply_change_v4 delegating cleanly to apply_change_v5 for single-write callers.
create or replace function glossary_private.apply_change_v4(
  kind text,
  action text,
  item jsonb,
  pending uuid[],
  via_batch text default null,
  op_source text default 'single',
  p_batch_id uuid default null
) returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v5(
    kind, action, item, pending, via_batch, op_source, p_batch_id, null, null, false, null
  )
$$;

-- 3. Optimize batch_v2: verify caller_role & account ONCE, lock glossary_state ONCE,
--    deduplicate language_pairs upserts, and bump glossary_state ONCE at commit.
create or replace function glossary_private.batch_v2(op text, context jsonb, items jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  c_role text := glossary_private.caller_role();
  version bigint;
  acct uuid := (context->>'accountId')::uuid;
  acct_name text;
  filter_id uuid := (context->>'productId')::uuid;
  dest uuid := (context->>'destination')::uuid;
  src_loc text := context->>'sourceLocale';
  dst_loc text := context->>'targetLocale';
  v_batch_id uuid;
  v_op_source text;
  input jsonb;
  current_entry public.glossary_entries;
  payload jsonb;
  pending uuid[] := '{}';
  update_idx integer := 0;
  merge_action text;
  n integer := 0;
  seen_products uuid[] := '{}';
  seen_null_product boolean := false;
  row_prod uuid;
begin
  if c_role is null then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  if op is null or op not in ('create', 'merge_customer', 'move', 'archive', 'restore')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 1000
    or octet_length(items::text) > 8388608 or (op = 'move' and not context ? 'destination')
    then raise exception 'Invalid batch'; end if;

  v_batch_id := coalesce(nullif(context->>'batchId', '')::uuid, gen_random_uuid());
  v_op_source := case op
    when 'create' then 'import'
    when 'merge_customer' then 'merge_customer'
    when 'move' then 'bulk_move'
    when 'archive' then 'bulk_archive'
    when 'restore' then 'bulk_restore'
  end;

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

  -- Pre-resolve active account name when present; if null (archived/missing), apply_change_v5 raises
  -- Inactive scope in its exact canonical order (after Stale revision checks).
  select name into acct_name from public.accounts where id = acct and archived_at is null;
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
        or payload->>'sourceLocale' is distinct from src_loc
        or payload->>'targetLocale' is distinct from dst_loc then raise exception 'Invalid batch'; end if;
      perform glossary_private.apply_change_v5(
        'term', 'create',
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version end),
        '{}', 'import_create', v_op_source, v_batch_id, c_role, version, true, acct_name
      );
      row_prod := nullif(payload->>'productId', '')::uuid;
      if row_prod is null then seen_null_product := true;
      elsif not (row_prod = any(seen_products)) then seen_products := array_append(seen_products, row_prod); end if;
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
            and source_locale = src_loc
            and target_locale = dst_loc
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
        perform glossary_private.apply_change_v5(
          'term', 'edit',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version end),
          pending[update_idx + 1:], 'merge_customer', v_op_source, v_batch_id, c_role, version, true, acct_name
        );
        row_prod := current_entry.product_id;
        if row_prod is null then seen_null_product := true;
        elsif not (row_prod = any(seen_products)) then seen_products := array_append(seen_products, row_prod); end if;
      else
        if not input ? 'productId'
          or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
          then raise exception 'Invalid batch'; end if;
        payload := (input - 'id' - 'revision' - 'createdBy' - 'createdAt' - 'mergeAction')
          || jsonb_build_object('provenance', 'customer_glossary');
        if payload->>'accountId' is distinct from acct::text
          or payload->>'sourceLocale' is distinct from src_loc
          or payload->>'targetLocale' is distinct from dst_loc then raise exception 'Invalid batch'; end if;
        perform glossary_private.apply_change_v5(
          'term', 'create',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version end),
          '{}', 'merge_customer', v_op_source, v_batch_id, c_role, version, true, acct_name
        );
        row_prod := nullif(payload->>'productId', '')::uuid;
        if row_prod is null then seen_null_product := true;
        elsif not (row_prod = any(seen_products)) then seen_products := array_append(seen_products, row_prod); end if;
      end if;
    else
      select * into current_entry from public.glossary_entries
        where id = (input->>'id')::uuid and revision = (input->>'revision')::integer
        and account_id = acct and source_locale = src_loc and target_locale = dst_loc
        and (filter_id is null or product_id is null or product_id = filter_id);
      if not found then raise exception 'Stale revision'; end if;
      payload := jsonb_build_object(
        'id', current_entry.id, 'revision', current_entry.revision,
        'accountId', acct, 'sourceLocale', current_entry.source_locale, 'targetLocale', current_entry.target_locale,
        'source', current_entry.source, 'target', current_entry.target, 'notes', current_entry.notes,
        'productId', case when op = 'move' then dest else current_entry.product_id end,
        'categoryId', current_entry.category_id, 'partOfSpeech', current_entry.part_of_speech,
        'provenance', current_entry.provenance, 'examples', current_entry.examples
      );
      perform glossary_private.apply_change_v5(
        'term', case when op = 'move' then 'edit' else op end,
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version end),
        pending[n + 2:], null, v_op_source, v_batch_id, c_role, version, true, acct_name
      );
      if op <> 'archive' then
        row_prod := case when op = 'move' then dest else current_entry.product_id end;
        if row_prod is null then seen_null_product := true;
        elsif not (row_prod = any(seen_products)) then seen_products := array_append(seen_products, row_prod); end if;
      end if;
    end if;
    n := n + 1;
  end loop;

  -- Upsert language pairs once per distinct product in the batch (instead of once per row).
  if seen_null_product then
    insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
    values (acct, null, src_loc, dst_loc)
    on conflict do nothing;
  end if;
  foreach row_prod in array seen_products loop
    insert into public.language_pairs(account_id, product_id, source_locale, target_locale)
    values (acct, row_prod, src_loc, dst_loc)
    on conflict do nothing;
  end loop;

  -- Bump global revision once for the entire atomic batch (preserves revision = version + n).
  update public.glossary_state set revision = revision + n, changed_at = clock_timestamp() where singleton = true;
  return n;
end $$;

commit;
