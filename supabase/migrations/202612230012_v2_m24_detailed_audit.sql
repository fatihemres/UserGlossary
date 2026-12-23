-- User Glossary V2 / M2.4 Final Review — Detailed Grouped & Paginated
-- Terminology Audit (all fields including Category, Product, POS, Provenance,
-- Notes & Examples), Bulk/Import Batch Grouping, and Server-Paginated
-- Administrative Access Audit.
--
-- Append-only migration preserving migrations 001-011, immutability of
-- existing terminology_audit_log rows, pg-safeupdate WHERE predicates,
-- empty search_path, granular RBAC, and Admin-only permanent deletion.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.terminology_audit_log, public.admin_audit_log in share row exclusive mode;

-- 1. Extend terminology_audit_log with operation_source and batch_id for grouped bulk/import summaries.
alter table public.terminology_audit_log
  add column operation_source text not null default 'single' check (
    operation_source in (
      'single',
      'import',
      'merge_customer',
      'bulk_move',
      'bulk_archive',
      'bulk_restore',
      'category_reassign'
    )
  ),
  add column batch_id uuid null;

create index terminology_audit_log_batch_idx
  on public.terminology_audit_log (batch_id, created_at desc)
  where batch_id is not null;
create index terminology_audit_log_opsrc_idx
  on public.terminology_audit_log (operation_source, created_at desc);

-- 2. Enrich stored term snapshots with human-readable account_name, product_name & category_name
-- so field-level before/after diffs remain accurate even if catalog entities are renamed or deleted.
create function glossary_private.enrich_term_snapshot(p_snap jsonb)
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
  v_acct_id := nullif(p_snap->>'account_id', '')::uuid;
  v_prod_id := nullif(p_snap->>'product_id', '')::uuid;
  v_cat_id := nullif(p_snap->>'category_id', '')::uuid;

  if v_acct_id is not null then
    select name into v_acct_name from public.accounts where id = v_acct_id;
  end if;
  if v_prod_id is not null then
    select name into v_prod_name from public.products where id = v_prod_id;
  else
    v_prod_name := 'All';
  end if;
  if v_cat_id is not null then
    select name into v_cat_name from public.categories where id = v_cat_id;
  else
    v_cat_name := 'General';
  end if;

  return p_snap || jsonb_build_object(
    'account_name', coalesce(nullif(p_snap->>'account_name', ''), v_acct_name, 'Account'),
    'product_name', coalesce(nullif(p_snap->>'product_name', ''), v_prod_name, 'All'),
    'category_name', coalesce(nullif(p_snap->>'category_name', ''), v_cat_name, 'General')
  );
end $$;
revoke all on function glossary_private.enrich_term_snapshot(jsonb) from public, anon, authenticated;

create function glossary_private.record_term_audit_v2(
  p_action text,
  p_actor uuid,
  p_before jsonb,
  p_after jsonb,
  p_at timestamptz,
  p_op_source text default 'single',
  p_batch_id uuid default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  enriched_before jsonb := glossary_private.enrich_term_snapshot(p_before);
  enriched_after jsonb := glossary_private.enrich_term_snapshot(p_after);
  ref jsonb := coalesce(enriched_after, enriched_before);
  v_acct_id uuid := (ref->>'account_id')::uuid;
  v_prod_id uuid := nullif(ref->>'product_id', '')::uuid;
begin
  insert into public.terminology_audit_log (
    entry_id, action, operation_source, batch_id, actor_id,
    account_id, account_name, product_id, product_name,
    source_locale, target_locale, source_text, target_text,
    before_snapshot, after_snapshot, created_at
  )
  values (
    (ref->>'id')::uuid,
    p_action,
    coalesce(nullif(p_op_source, ''), 'single'),
    p_batch_id,
    p_actor,
    v_acct_id,
    coalesce(ref->>'account_name', 'Account'),
    v_prod_id,
    coalesce(ref->>'product_name', 'All'),
    coalesce(ref->>'source_locale', ''),
    coalesce(ref->>'target_locale', ''),
    coalesce(ref->>'source', ''),
    coalesce(ref->>'target', ''),
    enriched_before,
    enriched_after,
    p_at
  );
end $$;
revoke all on function glossary_private.record_term_audit_v2(text, uuid, jsonb, jsonb, timestamptz, text, uuid)
  from public, anon, authenticated;

create or replace function glossary_private.record_term_audit(
  p_action text,
  p_actor uuid,
  p_before jsonb,
  p_after jsonb,
  p_at timestamptz
) returns void language sql security definer set search_path = '' as $$
  select glossary_private.record_term_audit_v2(p_action, p_actor, p_before, p_after, p_at, 'single', null)
$$;

-- 3. Propagate operation_source & batch_id through apply_change_v4 and batch_v2.
create function glossary_private.apply_change_v4(
  kind text,
  action text,
  item jsonb,
  pending uuid[],
  via_batch text default null,
  op_source text default 'single',
  p_batch_id uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c_role text := glossary_private.caller_role();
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
  cat_row public.categories;
  cat_batch_id uuid;
  affected integer;
  edit_perm text;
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
  if kind = 'account' then
    if not glossary_private.has_global_permission('manageAccounts') then
      raise insufficient_privilege using message = 'Insufficient permissions to manage accounts';
    end if;
  elsif kind = 'product' then
    if action <> 'create' then
      select account_id into parent from public.products where id = row_id;
    end if;
    if parent is null or not glossary_private.can_manage_products(parent) then
      raise insufficient_privilege using message = 'Insufficient permissions to manage products in this account';
    end if;
  elsif kind = 'category' then
    if not glossary_private.has_global_permission('manageCategories') then
      raise insufficient_privilege using message = 'Insufficient permissions to manage categories';
    end if;
    if action = 'archive' and coalesce(item->>'reassignToGeneral', 'false') = 'true'
      and c_role not in ('admin', 'project_manager') then
      raise insufficient_privilege using message = 'Insufficient permissions to reassign terms across accounts';
    end if;
  elsif kind = 'language_pair' then
    if action <> 'create' then raise exception 'Invalid operation'; end if;
    if not (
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
          or not glossary_private.has_scope_permission('mergeCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
          raise insufficient_privilege using message = 'Insufficient permissions to merge Customer Glossary imports in this scope';
        end if;
      elsif via_batch = 'import_create' then
        if prov = 'customer_glossary' then
          if not glossary_private.has_scope_permission('importCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
            raise insufficient_privilege using message = 'Insufficient permissions to import Customer Glossary entries in this scope';
          end if;
        else
          if not glossary_private.has_scope_permission('importUserGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
            raise insufficient_privilege using message = 'Insufficient permissions to import User Glossary entries in this scope';
          end if;
        end if;
      else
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
        if not glossary_private.has_scope_permission('mergeCustomerGlossary', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'write')
          or not glossary_private.has_scope_permission('mergeCustomerGlossary', parent, product, item->>'sourceLocale', item->>'targetLocale', 'write') then
          raise insufficient_privilege using message = 'Insufficient permissions to merge Customer Glossary imports in this scope';
        end if;
      else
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
    elsif action = 'restore' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and archived_at is not null;
      if not found then
        raise exception 'Stale revision';
      end if;
      before_json := to_jsonb(existing_entry);
      if not glossary_private.has_scope_permission('restoreArchivedEntry', existing_entry.account_id, existing_entry.product_id, existing_entry.source_locale, existing_entry.target_locale, 'read') then
        raise insufficient_privilege using message = 'Insufficient permissions to restore archived entries in this scope';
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
      update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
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
    perform glossary_private.record_term_audit_v2(
      action, auth.uid(), before_json, to_jsonb(entry), stamp, coalesce(op_source, 'single'), p_batch_id
    );
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Stale revision'; end if;
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
  return row_id;
end $$;
revoke all on function glossary_private.apply_change_v4(text, text, jsonb, uuid[], text, text, uuid)
  from public, anon, authenticated;

create or replace function glossary_private.apply_change_v3(
  kind text, action text, item jsonb, pending uuid[], via_batch text default null
) returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v4(kind, action, item, pending, via_batch, 'single', null)
$$;

create or replace function glossary_private.apply_change_v2(kind text, action text, item jsonb, pending uuid[])
returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v4(kind, action, item, pending, null, 'single', null)
$$;

create or replace function glossary_private.mutate_v2(kind text, action text, item jsonb)
returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v4(kind, action, item, '{}'::uuid[], null, 'single', null)
$$;

-- Update batch_v2 to assign one consistent batch_id and operation_source across the whole batch/import!
create or replace function glossary_private.batch_v2(op text, context jsonb, items jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  version bigint;
  acct uuid := (context->>'accountId')::uuid;
  filter_id uuid := (context->>'productId')::uuid;
  dest uuid := (context->>'destination')::uuid;
  v_batch_id uuid;
  v_op_source text;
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
      perform glossary_private.apply_change_v4('term', 'create',
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        '{}', 'import_create', v_op_source, v_batch_id);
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
        perform glossary_private.apply_change_v4('term', 'edit',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          pending[update_idx + 1:], 'merge_customer', v_op_source, v_batch_id);
      else
        if not input ? 'productId'
          or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
          then raise exception 'Invalid batch'; end if;
        payload := (input - 'id' - 'revision' - 'createdBy' - 'createdAt' - 'mergeAction')
          || jsonb_build_object('provenance', 'customer_glossary');
        if payload->>'accountId' is distinct from acct::text
          or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
          or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
        perform glossary_private.apply_change_v4('term', 'create',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          '{}', 'merge_customer', v_op_source, v_batch_id);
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
        'productId', case when op = 'move' then dest else current_entry.product_id end,
        'categoryId', current_entry.category_id, 'partOfSpeech', current_entry.part_of_speech,
        'provenance', current_entry.provenance, 'examples', current_entry.examples
      );
      perform glossary_private.apply_change_v4('term', case when op = 'move' then 'edit' else op end,
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        pending[n + 2:], null, v_op_source, v_batch_id);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- 4. Update existing glossary_admin_audit_v2 with enriched snapshot labels, operationSource & batchId.
create or replace function public.glossary_admin_audit_v2(filters jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := nullif(filters->>'userId', '')::uuid;
  v_action text := nullif(filters->>'action', '');
  v_op_source text := nullif(filters->>'operationSource', '');
  v_account uuid := nullif(filters->>'accountId', '')::uuid;
  v_from timestamptz := nullif(filters->>'dateFrom', '')::timestamptz;
  v_to timestamptz := nullif(filters->>'dateTo', '')::timestamptz;
  v_q text := nullif(btrim(coalesce(filters->>'query', '')), '');
  v_limit integer := least(250, greatest(1, coalesce((filters->>'limit')::integer, 150)));
begin
  if glossary_private.caller_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Administrator permission required';
  end if;
  return coalesce((
    select jsonb_agg(row_obj order by row_obj->>'createdAt' desc)
    from (
      select jsonb_build_object(
        'id', l.id,
        'entryId', l.entry_id,
        'action', l.action,
        'operationSource', l.operation_source,
        'batchId', l.batch_id,
        'createdAt', l.created_at,
        'actorId', l.actor_id,
        'actorName', coalesce(nullif(btrim(m.display_name), ''), 'Team member'),
        'actorRole', m.role,
        'accountId', l.account_id,
        'accountName', l.account_name,
        'productId', l.product_id,
        'productName', l.product_name,
        'sourceLocale', l.source_locale,
        'targetLocale', l.target_locale,
        'source', l.source_text,
        'target', l.target_text,
        'beforeSnapshot', glossary_private.enrich_term_snapshot(l.before_snapshot),
        'afterSnapshot', glossary_private.enrich_term_snapshot(l.after_snapshot),
        'currentState', case
          when e.id is null then 'deleted'
          when e.archived_at is not null then 'archived'
          else 'active'
        end,
        'currentRevision', e.revision
      ) as row_obj
      from public.terminology_audit_log l
      left join public.provisioned_members m on m.user_id = l.actor_id
      left join public.glossary_entries e on e.id = l.entry_id
      where (v_actor is null or l.actor_id = v_actor)
        and (v_action is null or l.action = v_action)
        and (v_op_source is null or l.operation_source = v_op_source)
        and (v_account is null or l.account_id = v_account)
        and (v_from is null or l.created_at >= v_from)
        and (v_to is null or l.created_at <= v_to)
        and (
          v_q is null
          or l.source_text ilike '%' || v_q || '%'
          or l.target_text ilike '%' || v_q || '%'
          or l.account_name ilike '%' || v_q || '%'
          or l.product_name ilike '%' || v_q || '%'
          or coalesce(m.display_name, '') ilike '%' || v_q || '%'
          or coalesce(l.before_snapshot->>'notes', '') ilike '%' || v_q || '%'
          or coalesce(l.after_snapshot->>'notes', '') ilike '%' || v_q || '%'
        )
      order by l.created_at desc, l.id desc
      limit v_limit
    ) sub
  ), '[]'::jsonb);
end $$;

-- 5. Server-side paginated & grouped Terminology Audit RPC (Admin-only).
create function public.glossary_admin_audit_page_v2(filters jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := nullif(filters->>'userId', '')::uuid;
  v_action text := nullif(filters->>'action', '');
  v_op_source text := nullif(filters->>'operationSource', '');
  v_account uuid := nullif(filters->>'accountId', '')::uuid;
  v_from timestamptz := nullif(filters->>'dateFrom', '')::timestamptz;
  v_to timestamptz := nullif(filters->>'dateTo', '')::timestamptz;
  v_q text := nullif(btrim(coalesce(filters->>'query', '')), '');
  v_page integer := greatest(1, coalesce((filters->>'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((filters->>'pageSize')::integer, 25)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_items jsonb;
  v_total bigint := 0;
begin
  if glossary_private.caller_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Administrator permission required';
  end if;

  with matched as (
    select
      l.*,
      coalesce(nullif(btrim(m.display_name), ''), 'Team member') as actor_name,
      m.role as actor_role,
      case
        when e.id is null then 'deleted'
        when e.archived_at is not null then 'archived'
        else 'active'
      end as current_state,
      e.revision as current_revision
    from public.terminology_audit_log l
    left join public.provisioned_members m on m.user_id = l.actor_id
    left join public.glossary_entries e on e.id = l.entry_id
    where (v_actor is null or l.actor_id = v_actor)
      and (v_action is null or l.action = v_action)
      and (v_op_source is null or l.operation_source = v_op_source)
      and (v_account is null or l.account_id = v_account)
      and (v_from is null or l.created_at >= v_from)
      and (v_to is null or l.created_at <= v_to)
      and (
        v_q is null
        or l.source_text ilike '%' || v_q || '%'
        or l.target_text ilike '%' || v_q || '%'
        or l.account_name ilike '%' || v_q || '%'
        or l.product_name ilike '%' || v_q || '%'
        or coalesce(m.display_name, '') ilike '%' || v_q || '%'
        or coalesce(l.before_snapshot->>'notes', '') ilike '%' || v_q || '%'
        or coalesce(l.after_snapshot->>'notes', '') ilike '%' || v_q || '%'
      )
  ),
  grouped as (
    select
      coalesce(batch_id, id) as group_key,
      batch_id,
      count(*)::integer as entry_count,
      max(created_at) as sort_at,
      min(id::text) as sort_id,
      (array_agg(operation_source order by created_at desc))[1] as operation_source,
      (array_agg(actor_id order by created_at desc))[1] as actor_id,
      (array_agg(actor_name order by created_at desc))[1] as actor_name,
      (array_agg(actor_role order by created_at desc))[1] as actor_role,
      (array_agg(account_id order by created_at desc))[1] as account_id,
      (array_agg(account_name order by created_at desc))[1] as account_name,
      case when count(distinct product_name) = 1 then min(product_name) else 'Multiple products' end as product_name,
      (array_agg(source_locale order by created_at desc))[1] as source_locale,
      (array_agg(target_locale order by created_at desc))[1] as target_locale,
      count(*) filter (where action = 'create')::integer as cnt_create,
      count(*) filter (where action = 'edit')::integer as cnt_edit,
      count(*) filter (where action = 'archive')::integer as cnt_archive,
      count(*) filter (where action = 'restore')::integer as cnt_restore,
      count(*) filter (where action = 'permanent_delete')::integer as cnt_permanent_delete,
      (array_agg(source_text order by created_at desc))[1:4] as sample_sources,
      (array_agg(id order by created_at desc))[1] as single_id
    from matched
    group by coalesce(batch_id, id), batch_id
  ),
  counted as (
    select g.*, count(*) over() as total_count
    from grouped g
    order by g.sort_at desc, g.sort_id desc
    limit v_page_size offset v_offset
  )
  select
    coalesce(max(c.total_count), 0),
    coalesce(jsonb_agg(
      case
        when c.batch_id is not null and c.entry_count > 1 then
          jsonb_build_object(
            'kind', 'batch',
            'id', c.batch_id,
            'batchId', c.batch_id,
            'operationSource', c.operation_source,
            'entryCount', c.entry_count,
            'actionCounts', jsonb_build_object(
              'create', c.cnt_create,
              'edit', c.cnt_edit,
              'archive', c.cnt_archive,
              'restore', c.cnt_restore,
              'permanent_delete', c.cnt_permanent_delete
            ),
            'createdAt', c.sort_at,
            'actorId', c.actor_id,
            'actorName', c.actor_name,
            'actorRole', c.actor_role,
            'accountId', c.account_id,
            'accountName', c.account_name,
            'productName', c.product_name,
            'sourceLocale', c.source_locale,
            'targetLocale', c.target_locale,
            'sampleSources', to_jsonb(c.sample_sources)
          )
        else (
          select jsonb_build_object(
            'kind', 'entry',
            'id', m.id,
            'entryId', m.entry_id,
            'action', m.action,
            'operationSource', m.operation_source,
            'batchId', m.batch_id,
            'createdAt', m.created_at,
            'actorId', m.actor_id,
            'actorName', m.actor_name,
            'actorRole', m.actor_role,
            'accountId', m.account_id,
            'accountName', m.account_name,
            'productId', m.product_id,
            'productName', m.product_name,
            'sourceLocale', m.source_locale,
            'targetLocale', m.target_locale,
            'source', m.source_text,
            'target', m.target_text,
            'beforeSnapshot', glossary_private.enrich_term_snapshot(m.before_snapshot),
            'afterSnapshot', glossary_private.enrich_term_snapshot(m.after_snapshot),
            'currentState', m.current_state,
            'currentRevision', m.current_revision
          )
          from matched m where m.id = c.single_id
        )
      end
      order by c.sort_at desc, c.sort_id desc
    ), '[]'::jsonb)
  into v_total, v_items
  from counted c;

  -- If offset exceeded totalCount, compute totalCount cleanly for accurate pagination metadata.
  if v_total = 0 and v_offset > 0 then
    select count(*) into v_total from (
      select coalesce(l.batch_id, l.id)
      from public.terminology_audit_log l
      left join public.provisioned_members m on m.user_id = l.actor_id
      where (v_actor is null or l.actor_id = v_actor)
        and (v_action is null or l.action = v_action)
        and (v_op_source is null or l.operation_source = v_op_source)
        and (v_account is null or l.account_id = v_account)
        and (v_from is null or l.created_at >= v_from)
        and (v_to is null or l.created_at <= v_to)
        and (
          v_q is null
          or l.source_text ilike '%' || v_q || '%'
          or l.target_text ilike '%' || v_q || '%'
          or l.account_name ilike '%' || v_q || '%'
          or l.product_name ilike '%' || v_q || '%'
          or coalesce(m.display_name, '') ilike '%' || v_q || '%'
          or coalesce(l.before_snapshot->>'notes', '') ilike '%' || v_q || '%'
          or coalesce(l.after_snapshot->>'notes', '') ilike '%' || v_q || '%'
        )
      group by coalesce(l.batch_id, l.id), l.batch_id
    ) sub;
  end if;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total,
    'page', v_page,
    'pageSize', v_page_size,
    'hasMore', (v_offset + v_page_size) < v_total
  );
end $$;
revoke all on function public.glossary_admin_audit_page_v2(jsonb) from public, anon, authenticated;
grant execute on function public.glossary_admin_audit_page_v2(jsonb) to authenticated;

-- 6. Server-side paginated batch expansion RPC for grouped imports/bulk operations (Admin-only).
create function public.glossary_admin_audit_batch_v2(
  p_batch_id uuid,
  p_page integer default 1,
  p_page_size integer default 25
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_page integer := greatest(1, coalesce(p_page, 1));
  v_page_size integer := least(100, greatest(1, coalesce(p_page_size, 25)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_total bigint := 0;
  v_items jsonb;
begin
  if glossary_private.caller_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Administrator permission required';
  end if;
  if p_batch_id is null then
    raise exception 'Invalid batch ID';
  end if;

  select count(*) into v_total
  from public.terminology_audit_log
  where batch_id = p_batch_id;

  select coalesce(jsonb_agg(row_obj order by row_obj->>'createdAt' desc), '[]'::jsonb)
  into v_items
  from (
    select jsonb_build_object(
      'kind', 'entry',
      'id', l.id,
      'entryId', l.entry_id,
      'action', l.action,
      'operationSource', l.operation_source,
      'batchId', l.batch_id,
      'createdAt', l.created_at,
      'actorId', l.actor_id,
      'actorName', coalesce(nullif(btrim(m.display_name), ''), 'Team member'),
      'actorRole', m.role,
      'accountId', l.account_id,
      'accountName', l.account_name,
      'productId', l.product_id,
      'productName', l.product_name,
      'sourceLocale', l.source_locale,
      'targetLocale', l.target_locale,
      'source', l.source_text,
      'target', l.target_text,
      'beforeSnapshot', glossary_private.enrich_term_snapshot(l.before_snapshot),
      'afterSnapshot', glossary_private.enrich_term_snapshot(l.after_snapshot),
      'currentState', case
        when e.id is null then 'deleted'
        when e.archived_at is not null then 'archived'
        else 'active'
      end,
      'currentRevision', e.revision
    ) as row_obj
    from public.terminology_audit_log l
    left join public.provisioned_members m on m.user_id = l.actor_id
    left join public.glossary_entries e on e.id = l.entry_id
    where l.batch_id = p_batch_id
    order by l.created_at desc, l.id desc
    limit v_page_size offset v_offset
  ) sub;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total,
    'page', v_page,
    'pageSize', v_page_size,
    'hasMore', (v_offset + v_page_size) < v_total
  );
end $$;
revoke all on function public.glossary_admin_audit_batch_v2(uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.glossary_admin_audit_batch_v2(uuid, integer, integer) to authenticated;

-- 7. Server-side paginated & filterable Administrative Access Audit RPC (Admin-only, zero secrets).
create function public.glossary_admin_access_audit_v2(filters jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := nullif(filters->>'userId', '')::uuid;
  v_action text := nullif(filters->>'action', '');
  v_from timestamptz := nullif(filters->>'dateFrom', '')::timestamptz;
  v_to timestamptz := nullif(filters->>'dateTo', '')::timestamptz;
  v_q text := nullif(btrim(coalesce(filters->>'query', '')), '');
  v_page integer := greatest(1, coalesce((filters->>'page')::integer, 1));
  v_page_size integer := least(100, greatest(1, coalesce((filters->>'pageSize')::integer, 25)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_total bigint := 0;
  v_items jsonb;
begin
  if glossary_private.caller_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Administrator permission required';
  end if;

  select count(*) into v_total
  from public.admin_audit_log a
  left join public.provisioned_members actor_m on actor_m.user_id = a.actor_id
  left join public.provisioned_members target_m on target_m.user_id = a.target_user_id
  where (v_user is null or a.actor_id = v_user or a.target_user_id = v_user)
    and (v_action is null or a.action = v_action)
    and (v_from is null or a.created_at >= v_from)
    and (v_to is null or a.created_at <= v_to)
    and (
      v_q is null
      or coalesce(actor_m.display_name, '') ilike '%' || v_q || '%'
      or coalesce(target_m.display_name, '') ilike '%' || v_q || '%'
      or coalesce(a.details->>'displayName', '') ilike '%' || v_q || '%'
      or coalesce(a.details->>'role', '') ilike '%' || v_q || '%'
      or coalesce(a.details->>'reason', '') ilike '%' || v_q || '%'
      or a.action ilike '%' || v_q || '%'
    );

  select coalesce(jsonb_agg(row_obj order by row_obj->>'createdAt' desc), '[]'::jsonb)
  into v_items
  from (
    select jsonb_build_object(
      'id', a.id,
      'action', a.action,
      'actorId', a.actor_id,
      'actorName', coalesce(nullif(btrim(actor_m.display_name), ''), 'System'),
      'actorRole', actor_m.role,
      'targetUserId', a.target_user_id,
      'targetName', case
        when a.target_user_id is null then null
        else coalesce(nullif(btrim(target_m.display_name), ''), nullif(btrim(a.details->>'displayName'), ''), 'Member')
      end,
      'details', a.details - 'password' - 'temporaryPassword' - 'newPassword' - 'token' - 'secret',
      'createdAt', a.created_at
    ) as row_obj
    from public.admin_audit_log a
    left join public.provisioned_members actor_m on actor_m.user_id = a.actor_id
    left join public.provisioned_members target_m on target_m.user_id = a.target_user_id
    where (v_user is null or a.actor_id = v_user or a.target_user_id = v_user)
      and (v_action is null or a.action = v_action)
      and (v_from is null or a.created_at >= v_from)
      and (v_to is null or a.created_at <= v_to)
      and (
        v_q is null
        or coalesce(actor_m.display_name, '') ilike '%' || v_q || '%'
        or coalesce(target_m.display_name, '') ilike '%' || v_q || '%'
        or coalesce(a.details->>'displayName', '') ilike '%' || v_q || '%'
        or coalesce(a.details->>'role', '') ilike '%' || v_q || '%'
        or coalesce(a.details->>'reason', '') ilike '%' || v_q || '%'
        or a.action ilike '%' || v_q || '%'
      )
    order by a.created_at desc, a.id desc
    limit v_page_size offset v_offset
  ) sub;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total,
    'page', v_page,
    'pageSize', v_page_size,
    'hasMore', (v_offset + v_page_size) < v_total
  );
end $$;
revoke all on function public.glossary_admin_access_audit_v2(jsonb) from public, anon, authenticated;
grant execute on function public.glossary_admin_access_audit_v2(jsonb) to authenticated;

commit;
