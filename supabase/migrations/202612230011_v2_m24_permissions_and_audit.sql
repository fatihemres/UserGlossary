-- User Glossary V2 / M2.4 Review — Granular Configurable Permissions,
-- Independent Immutable Terminology Audit Log, Soft-Delete/Restore Enforcement,
-- Admin-Only Permanent Deletion, and Backend-Enforced Export Permissions.
--
-- Append-only migration preserving migrations 001-010, pg-safeupdate WHERE
-- predicates, empty search_path, creator immutability, last-admin guard,
-- D-V2-11 explicit V1->V2 role mapping, and legacy V1 RPC rejection.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.provisioned_members, public.member_grants, public.glossary_entries,
  public.entry_history, public.admin_audit_log in share row exclusive mode;

-- 1. Validation helpers for explicit allowlisted permission maps (zero Admin-only privilege escalation).
create function glossary_private.valid_permission_map(p_map jsonb, p_scope_only boolean default false)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  k text;
  v jsonb;
  allowed_global text[] := array[
    'viewGlossary',
    'createUserEntry',
    'editOwnEntry',
    'editOtherEntry',
    'createCustomerEntry',
    'editCustomerEntry',
    'softDeleteOwnEntry',
    'softDeleteOtherEntry',
    'importUserGlossary',
    'importCustomerGlossary',
    'mergeCustomerGlossary',
    'exportGlossary',
    'restoreArchivedEntry',
    'manageAccounts',
    'manageProducts',
    'manageCategories',
    'manageLanguagePairs'
  ];
  allowed_scope text[] := array[
    'viewGlossary',
    'createUserEntry',
    'editOwnEntry',
    'editOtherEntry',
    'createCustomerEntry',
    'editCustomerEntry',
    'softDeleteOwnEntry',
    'softDeleteOtherEntry',
    'importUserGlossary',
    'importCustomerGlossary',
    'mergeCustomerGlossary',
    'exportGlossary',
    'restoreArchivedEntry',
    'manageProducts',
    'manageLanguagePairs'
  ];
begin
  if p_map is null or jsonb_typeof(p_map) <> 'object' then
    return false;
  end if;
  for k, v in select key, value from jsonb_each(p_map) loop
    if jsonb_typeof(v) <> 'boolean' then
      return false;
    end if;
    if p_scope_only then
      if not (k = any(allowed_scope)) then
        return false;
      end if;
    else
      if not (k = any(allowed_global)) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end $$;
revoke all on function glossary_private.valid_permission_map(jsonb, boolean)
  from public, anon, authenticated;

-- 2. Extend provisioned_members and member_grants with validated granular permission maps.
alter table public.provisioned_members
  add column permission_overrides jsonb not null default '{}'::jsonb
    check (glossary_private.valid_permission_map(permission_overrides, false));

alter table public.member_grants
  add column permissions jsonb not null default '{}'::jsonb
    check (glossary_private.valid_permission_map(permissions, true));

-- 3. Preserve entry_history across Admin-only permanent deletions (no cascade delete!).
alter table public.entry_history drop constraint if exists entry_history_entry_id_fkey;
alter table public.entry_history drop constraint if exists entry_history_operation_check;
alter table public.entry_history
  add constraint entry_history_operation_check
  check (operation in ('create', 'edit', 'archive', 'restore', 'permanent_delete'));

-- 4. Independent, append-only Terminology Audit Log (never cascade-deleted, Admin read-only).
create table public.terminology_audit_log (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  action text not null check (action in ('create', 'edit', 'archive', 'restore', 'permanent_delete')),
  actor_id uuid not null,
  account_id uuid not null,
  account_name text not null,
  product_id uuid null,
  product_name text not null,
  source_locale text not null,
  target_locale text not null,
  source_text text not null,
  target_text text not null,
  before_snapshot jsonb null,
  after_snapshot jsonb null,
  created_at timestamptz not null default clock_timestamp()
);
create index terminology_audit_log_created_idx on public.terminology_audit_log (created_at desc, id desc);
create index terminology_audit_log_actor_idx on public.terminology_audit_log (actor_id, created_at desc);
create index terminology_audit_log_account_idx on public.terminology_audit_log (account_id, created_at desc);
create index terminology_audit_log_action_idx on public.terminology_audit_log (action, created_at desc);
create index terminology_audit_log_entry_idx on public.terminology_audit_log (entry_id, created_at desc);

alter table public.terminology_audit_log enable row level security;
revoke all on public.terminology_audit_log from public, anon, authenticated;
grant select on public.terminology_audit_log to authenticated;
create policy admin_read on public.terminology_audit_log
  for select to authenticated
  using ((select glossary_private.caller_role()) = 'admin');

-- Immutability guard: terminology audit records cannot be altered or deleted.
create function glossary_private.guard_immutable_audit() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Terminology audit history is immutable and cannot be modified or deleted';
end $$;
revoke all on function glossary_private.guard_immutable_audit() from public, anon, authenticated;

create trigger terminology_audit_log_immutable
  before update or delete on public.terminology_audit_log
  for each row execute function glossary_private.guard_immutable_audit();

-- Backfill existing entry_history records into terminology_audit_log preserving chronological before/after state.
with ordered as (
  select
    h.entry_id,
    h.revision,
    h.operation,
    h.actor_id,
    h.changed_at,
    h.snapshot,
    lag(h.snapshot) over (partition by h.entry_id order by h.revision) as prev_snapshot
  from public.entry_history h
)
insert into public.terminology_audit_log (
  entry_id, action, actor_id, account_id, account_name, product_id, product_name,
  source_locale, target_locale, source_text, target_text,
  before_snapshot, after_snapshot, created_at
)
select
  o.entry_id,
  o.operation,
  o.actor_id,
  (o.snapshot->>'account_id')::uuid,
  coalesce(a.name, 'Account'),
  nullif(o.snapshot->>'product_id', '')::uuid,
  coalesce(p.name, 'All'),
  o.snapshot->>'source_locale',
  o.snapshot->>'target_locale',
  coalesce(o.snapshot->>'source', ''),
  coalesce(o.snapshot->>'target', ''),
  case when o.operation = 'create' then null else o.prev_snapshot end,
  case when o.operation = 'permanent_delete' then null else o.snapshot end,
  o.changed_at
from ordered o
left join public.accounts a on a.id = (o.snapshot->>'account_id')::uuid
left join public.products p on p.id = nullif(o.snapshot->>'product_id', '')::uuid;

-- Helper to write enriched terminology audit records inside private mutations.
create function glossary_private.record_term_audit(
  p_action text,
  p_actor uuid,
  p_before jsonb,
  p_after jsonb,
  p_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $$
declare
  ref jsonb := coalesce(p_after, p_before);
  v_acct_id uuid := (ref->>'account_id')::uuid;
  v_prod_id uuid := nullif(ref->>'product_id', '')::uuid;
  v_acct_name text;
  v_prod_name text;
begin
  select name into v_acct_name from public.accounts where id = v_acct_id;
  if v_prod_id is not null then
    select name into v_prod_name from public.products where id = v_prod_id;
  else
    v_prod_name := 'All';
  end if;
  insert into public.terminology_audit_log (
    entry_id, action, actor_id, account_id, account_name, product_id, product_name,
    source_locale, target_locale, source_text, target_text,
    before_snapshot, after_snapshot, created_at
  )
  values (
    (ref->>'id')::uuid,
    p_action,
    p_actor,
    v_acct_id,
    coalesce(v_acct_name, 'Account'),
    v_prod_id,
    coalesce(v_prod_name, 'All'),
    coalesce(ref->>'source_locale', ''),
    coalesce(ref->>'target_locale', ''),
    coalesce(ref->>'source', ''),
    coalesce(ref->>'target', ''),
    p_before,
    p_after,
    p_at
  );
end $$;
revoke all on function glossary_private.record_term_audit(text, uuid, jsonb, jsonb, timestamptz)
  from public, anon, authenticated;

-- 5. Granular Permission Evaluation Helpers (Non-Recursive SECURITY DEFINER, search_path = '').
-- Default Translator grant template: viewGlossary, createUserEntry, editOwnEntry, exportGlossary = true; rest = false.
create function glossary_private.grant_has_perm(p_perms jsonb, p_perm text) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when p_perms is not null and p_perms ? p_perm then (p_perms ->> p_perm)::boolean
    when p_perm in ('viewGlossary', 'createUserEntry', 'editOwnEntry', 'exportGlossary') then true
    else false
  end
$$;
revoke all on function glossary_private.grant_has_perm(jsonb, text) from public, anon, authenticated;

-- Global / catalog baseline permission for the current active member (never allows Admin downgrade).
create function glossary_private.has_global_permission(p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then false
    else coalesce((
      select case m.role
        when 'admin' then true
        when 'project_manager' then coalesce((m.permission_overrides ->> p_perm)::boolean, true)
        when 'translator' then
          case
            when p_perm in ('manageAccounts', 'manageProducts', 'manageCategories', 'manageLanguagePairs')
              then coalesce((m.permission_overrides ->> p_perm)::boolean, false)
            else false
          end
        else false
      end
      from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and m.must_change_password = false
    ), false)
  end
$$;
revoke all on function glossary_private.has_global_permission(text) from public, anon, authenticated;

-- Scoped permission evaluator with deterministic overlapping union ("any matching grant allows"):
-- - mode 'read': supports account-wide All inheritance (p_product IS NULL matches any grant on that account + pair).
-- - mode 'write': product-specific grant NEVER expands writes to account-wide All (p_product IS NULL).
-- - Any non-view permission requires viewGlossary on a matching grant.
create function glossary_private.has_scope_permission(
  p_perm text,
  p_account uuid,
  p_product uuid,
  p_src text,
  p_dst text,
  p_mode text default 'write'
) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  m public.provisioned_members;
  pm_global_view boolean;
  pm_global_perm boolean;
begin
  if auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    return false;
  end if;
  select * into m from public.provisioned_members
  where user_id = auth.uid() and active = true and must_change_password = false;
  if not found then
    return false;
  end if;
  if m.role = 'admin' then
    return true;
  end if;

  if m.role = 'project_manager' then
    pm_global_view := coalesce((m.permission_overrides ->> 'viewGlossary')::boolean, true);
    pm_global_perm := coalesce((m.permission_overrides ->> p_perm)::boolean, true);
    if pm_global_view and pm_global_perm then
      return true;
    end if;
    -- If restricted globally via overrides, allow explicitly granted scope overrides in member_grants.
  end if;

  if p_account is null then
    return false;
  end if;

  if p_mode = 'read' then
    return exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (p_product is null or g.product_id is null or g.product_id = p_product)
        and (
          g.source_locale is null
          or (p_src is not null and p_dst is not null and g.source_locale = p_src and g.target_locale = p_dst)
        )
        and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
        and glossary_private.grant_has_perm(g.permissions, p_perm)
    );
  else
    return exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (g.product_id is null or (p_product is not null and g.product_id = p_product))
        and (
          g.source_locale is null
          or (p_src is not null and p_dst is not null and g.source_locale = p_src and g.target_locale = p_dst)
        )
        and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
        and glossary_private.grant_has_perm(g.permissions, p_perm)
    );
  end if;
end $$;
revoke all on function glossary_private.has_scope_permission(text, uuid, uuid, text, text, text)
  from public, anon, authenticated;

-- Account-level product management helper (global manageProducts on authorized account OR account-wide grant manageProducts).
create function glossary_private.can_manage_products(p_account uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then
      glossary_private.has_global_permission('manageProducts')
      or exists(
        select 1 from public.member_grants g
        where g.user_id = auth.uid()
          and g.account_id = p_account
          and g.product_id is null
          and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
          and glossary_private.grant_has_perm(g.permissions, 'manageProducts')
      )
    when 'translator' then
      (
        glossary_private.has_global_permission('manageProducts')
        and glossary_private.can_read_account(p_account)
      )
      or exists(
        select 1 from public.member_grants g
        where g.user_id = auth.uid()
          and g.account_id = p_account
          and g.product_id is null
          and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
          and glossary_private.grant_has_perm(g.permissions, 'manageProducts')
      )
    else false
  end
$$;
revoke all on function glossary_private.can_manage_products(uuid) from public, anon, authenticated;

-- Update existing RLS helpers in place to honor granular permissions (preserving exact signatures!).
create or replace function glossary_private.can_read_account(p_account uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then
      glossary_private.has_global_permission('viewGlossary')
      or exists(
        select 1 from public.member_grants g
        where g.user_id = auth.uid()
          and g.account_id = p_account
          and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
      )
    when 'translator' then exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
    )
    else false
  end
$$;

create or replace function glossary_private.can_read_product(p_account uuid, p_product uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then
      glossary_private.has_global_permission('viewGlossary')
      or exists(
        select 1 from public.member_grants g
        where g.user_id = auth.uid()
          and g.account_id = p_account
          and (g.product_id is null or g.product_id = p_product)
          and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
      )
    when 'translator' then exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (g.product_id is null or g.product_id = p_product)
        and glossary_private.grant_has_perm(g.permissions, 'viewGlossary')
    )
    else false
  end
$$;

create or replace function glossary_private.can_read_entry(
  p_account uuid, p_product uuid, p_src text, p_dst text
) returns boolean
language sql stable security definer set search_path = '' as $$
  select glossary_private.has_scope_permission('viewGlossary', p_account, p_product, p_src, p_dst, 'read')
$$;

-- Tighten glossary_entries and entry_history RLS so archived entries require restoreArchivedEntry
-- and Admins can inspect preserved entry_history even after permanent deletion.
drop policy scoped_read on public.glossary_entries;
create policy scoped_read on public.glossary_entries
  for select to authenticated
  using (
    (archived_at is null and (select glossary_private.can_read_entry(account_id, product_id, source_locale, target_locale)))
    or
    (archived_at is not null and (select glossary_private.has_scope_permission('restoreArchivedEntry', account_id, product_id, source_locale, target_locale, 'read')))
  );

drop policy scoped_read on public.entry_history;
create policy scoped_read on public.entry_history
  for select to authenticated
  using (
    (select glossary_private.caller_role()) = 'admin'
    or exists(
      select 1 from public.glossary_entries e
      where e.id = entry_history.entry_id
        and (
          (e.archived_at is null and (select glossary_private.can_read_entry(e.account_id, e.product_id, e.source_locale, e.target_locale)))
          or
          (e.archived_at is not null and (select glossary_private.has_scope_permission('restoreArchivedEntry', e.account_id, e.product_id, e.source_locale, e.target_locale, 'read')))
        )
    )
  );

grant execute on function
  glossary_private.has_global_permission(text),
  glossary_private.has_scope_permission(text, uuid, uuid, text, text, text),
  glossary_private.can_manage_products(uuid)
to authenticated;

-- 6. Update glossary_me() to include permissionOverrides and per-grant permissions.
create or replace function public.glossary_me()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  m public.provisioned_members;
  grants jsonb;
begin
  if not glossary_private.is_authenticated_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  select * into strict m from public.provisioned_members where user_id = auth.uid();
  if m.role in ('translator', 'project_manager') and not m.must_change_password then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', g.id,
      'accountId', g.account_id,
      'productId', g.product_id,
      'sourceLocale', g.source_locale,
      'targetLocale', g.target_locale,
      'permissions', g.permissions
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
    'permissionOverrides', case when m.role = 'admin' then '{}'::jsonb else m.permission_overrides end,
    'grants', grants
  );
end $$;

-- 7. Update glossary_snapshot_v2() so archivedCategories respects manageCategories cleanly.
create or replace function public.glossary_snapshot_v2(p_account uuid, p_source text, p_target text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  selected uuid;
  can_cats boolean;
begin
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  can_cats := glossary_private.has_global_permission('manageCategories');
  select id into selected from public.accounts where archived_at is null
    order by (id = p_account) desc, name, id limit 1;
  return jsonb_build_object(
    'accountId', selected,
    'accounts', coalesce((select jsonb_agg(a order by name, id) from public.accounts a where archived_at is null), '[]'),
    'products', coalesce((select jsonb_agg(p order by name, id) from public.products p where account_id = selected and archived_at is null), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'notes', c.notes, 'isDefault', c.is_default, 'revision', c.revision
    ) order by c.is_default desc, c.name, c.id) from public.categories c where c.archived_at is null), '[]'),
    'archivedCategories', case when can_cats then coalesce((select jsonb_agg(jsonb_build_object(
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

-- 8. Backend-enforced Export Snapshot RPC (enforces exportGlossary per scope & row!).
create function public.glossary_export_snapshot_v2(
  p_account uuid, p_product uuid, p_source text, p_target text
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  selected uuid;
  can_export_scope boolean;
begin
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  select id into selected from public.accounts where id = p_account and archived_at is null;
  if selected is null then
    raise insufficient_privilege using message = 'Insufficient permissions to export this scope';
  end if;

  if p_product is not null then
    can_export_scope := glossary_private.has_scope_permission('exportGlossary', selected, p_product, p_source, p_target, 'read');
  else
    can_export_scope :=
      glossary_private.has_scope_permission('exportGlossary', selected, null, p_source, p_target, 'read')
      or exists(
        select 1 from public.products p
        where p.account_id = selected and p.archived_at is null
          and glossary_private.has_scope_permission('exportGlossary', selected, p.id, p_source, p_target, 'read')
      );
  end if;

  if not can_export_scope then
    raise insufficient_privilege using message = 'Insufficient permissions to export this scope';
  end if;

  return jsonb_build_object(
    'accountId', selected,
    'accounts', coalesce((select jsonb_agg(a order by name, id) from public.accounts a where archived_at is null), '[]'),
    'products', coalesce((select jsonb_agg(p order by name, id) from public.products p where account_id = selected and archived_at is null), '[]'),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'notes', c.notes, 'isDefault', c.is_default, 'revision', c.revision
    ) order by c.is_default desc, c.name, c.id) from public.categories c where c.archived_at is null), '[]'),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'accountId', account_id, 'productId', product_id, 'categoryId', category_id,
      'sourceLocale', source_locale, 'targetLocale', target_locale, 'source', source, 'target', target,
      'partOfSpeech', part_of_speech, 'provenance', provenance, 'examples', examples, 'notes', notes,
      'revision', revision, 'createdAt', created_at, 'createdBy', created_by,
      'createdByName', glossary_private.actor_display_name(created_by),
      'updatedAt', updated_at, 'updatedBy', updated_by,
      'updatedByName', glossary_private.actor_display_name(updated_by)
    ) order by id) from public.glossary_entries
      where account_id = selected
        and source_locale = p_source
        and target_locale = p_target
        and archived_at is null
        and (p_product is null or product_id is null or product_id = p_product)
        and glossary_private.has_scope_permission('exportGlossary', account_id, product_id, source_locale, target_locale, 'read')), '[]'),
    'revision', (select revision from public.glossary_state),
    'changedAt', (select changed_at from public.glossary_state)
  );
end $$;
revoke all on function public.glossary_export_snapshot_v2(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.glossary_export_snapshot_v2(uuid, uuid, text, text) to authenticated;

-- 9. Granular-permission-enforced private mutation implementation (with terminology audit & Admin permanent delete).
create function glossary_private.apply_change_v3(
  kind text, action text, item jsonb, pending uuid[], via_batch text default null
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
    -- kind = 'term'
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
          -- Legacy null provenance create requires user import/create permission (Admin/PM or explicitly permitted).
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

        -- Prevent unauthorized promotion of a User/legacy entry to Customer Glossary.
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
        for existing_entry in
          select * from public.glossary_entries where category_id = row_id and archived_at is null
        loop
          update public.glossary_entries
          set category_id = default_cat, revision = revision + 1, updated_at = stamp, updated_by = auth.uid()
          where id = existing_entry.id
          returning * into entry;
          insert into public.entry_history(entry_id, revision, operation, snapshot)
          values(entry.id, entry.revision, 'edit', to_jsonb(entry));
          perform glossary_private.record_term_audit('edit', auth.uid(), to_jsonb(existing_entry), to_jsonb(entry), stamp);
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
    -- kind = 'term'
    if action = 'permanent_delete' then
      select * into existing_entry from public.glossary_entries
      where id = row_id and revision = expected and archived_at is not null;
      if not found then raise exception 'Stale revision'; end if;
      before_json := to_jsonb(existing_entry);
      insert into public.entry_history(entry_id, revision, operation, snapshot, changed_at, actor_id)
      values (existing_entry.id, existing_entry.revision + 1, 'permanent_delete', before_json, stamp, auth.uid());
      perform glossary_private.record_term_audit('permanent_delete', auth.uid(), before_json, null, stamp);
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
    perform glossary_private.record_term_audit(action, auth.uid(), before_json, to_jsonb(entry), stamp);
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Stale revision'; end if;
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
  return row_id;
end $$;
revoke all on function glossary_private.apply_change_v3(text, text, jsonb, uuid[], text)
  from public, anon, authenticated;

-- Route apply_change_v2 and mutate_v2 through apply_change_v3 seamlessly.
create or replace function glossary_private.apply_change_v2(kind text, action text, item jsonb, pending uuid[])
returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v3(kind, action, item, pending, null)
$$;

create or replace function glossary_private.mutate_v2(kind text, action text, item jsonb)
returns uuid language sql security definer set search_path = '' as $$
  select glossary_private.apply_change_v3(kind, action, item, '{}'::uuid[], null)
$$;

-- 10. Update batch_v2 to enforce granular scoped permissions per operation and item!
create or replace function glossary_private.batch_v2(op text, context jsonb, items jsonb)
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
      perform glossary_private.apply_change_v3('term', 'create',
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        '{}', 'import_create');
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
        perform glossary_private.apply_change_v3('term', 'edit',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          pending[update_idx + 1:], 'merge_customer');
      else
        if not input ? 'productId'
          or (filter_id is not null and (input->>'productId')::uuid <> filter_id)
          then raise exception 'Invalid batch'; end if;
        payload := (input - 'id' - 'revision' - 'createdBy' - 'createdAt' - 'mergeAction')
          || jsonb_build_object('provenance', 'customer_glossary');
        if payload->>'accountId' is distinct from acct::text
          or payload->>'sourceLocale' is distinct from context->>'sourceLocale'
          or payload->>'targetLocale' is distinct from context->>'targetLocale' then raise exception 'Invalid batch'; end if;
        perform glossary_private.apply_change_v3('term', 'create',
          payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
          '{}', 'merge_customer');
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
      perform glossary_private.apply_change_v3('term', case when op = 'move' then 'edit' else op end,
        payload || jsonb_build_object('reviewedRevision', case when context->>'reviewed' = 'true' then version + n end),
        pending[n + 2:], null);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- 11. Update glossary_records_v2 to honor granular restoreArchivedEntry & catalog permissions.
create or replace function public.glossary_records_v2(context jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  acct uuid := (context->>'accountId')::uuid;
  product uuid := (context->>'productId')::uuid;
  term uuid := (context->>'entryId')::uuid;
  src text := context->>'sourceLocale';
  dst text := context->>'targetLocale';
  can_acct boolean;
  can_prod boolean;
  can_cat boolean;
  can_restore_scope boolean;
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
      where e.id = term and e.account_id = acct and e.source_locale = src
      and e.target_locale = dst and (product is null or e.product_id is null or e.product_id = product)), '[]');
  end if;

  if context->>'catalog' = 'true' then
    can_acct := glossary_private.has_global_permission('manageAccounts');
    can_prod := acct is not null and glossary_private.can_manage_products(acct);
    can_cat := glossary_private.has_global_permission('manageCategories');
    if not (can_acct or can_prod or can_cat) then
      raise insufficient_privilege using message = 'Insufficient permissions';
    end if;
    return coalesce((select jsonb_agg(r order by r.at desc) from (
      select 'account' as kind, id, name as source, revision, archived_at as at
        from public.accounts where archived_at is not null and can_acct
      union all
      select 'product', id, name, revision, archived_at
        from public.products where account_id = acct and archived_at is not null and can_prod
      union all
      select 'category', id, name, revision, archived_at
        from public.categories where archived_at is not null and can_cat
    ) r), '[]');
  end if;

  if product is not null then
    can_restore_scope := glossary_private.has_scope_permission('restoreArchivedEntry', acct, product, src, dst, 'read');
  else
    can_restore_scope :=
      glossary_private.has_scope_permission('restoreArchivedEntry', acct, null, src, dst, 'read')
      or exists(
        select 1 from public.products p
        where p.account_id = acct and p.archived_at is null
          and glossary_private.has_scope_permission('restoreArchivedEntry', acct, p.id, src, dst, 'read')
      );
  end if;
  if not can_restore_scope then
    raise insufficient_privilege using message = 'Insufficient permissions to inspect archived entries in this scope';
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', e.id, 'revision', e.revision, 'source', e.source, 'target', e.target, 'notes', e.notes,
    'productId', e.product_id, 'categoryId', e.category_id,
    'scope', coalesce(p.name, 'General'), 'category', coalesce(c.name, 'General'),
    'partOfSpeech', e.part_of_speech, 'provenance', e.provenance, 'examples', e.examples,
    'at', e.archived_at,
    'actor', e.updated_by,
    'actorName', glossary_private.actor_display_name(e.updated_by),
    'inactive', (p.archived_at is not null or c.archived_at is not null),
    'inactiveProduct', (p.archived_at is not null),
    'inactiveCategory', (c.archived_at is not null)
  ) order by e.archived_at desc)
    from public.glossary_entries e
    left join public.products p on p.id = e.product_id
    left join public.categories c on c.id = e.category_id
    where e.account_id = acct and e.source_locale = src and e.target_locale = dst
    and e.archived_at is not null
    and (product is null or e.product_id is null or e.product_id = product)
    and glossary_private.has_scope_permission('restoreArchivedEntry', e.account_id, e.product_id, e.source_locale, e.target_locale, 'read')), '[]');
end $$;

-- 12. Admin-only Terminology Audit RPC (supports user, action, account, date range, and text search).
create function public.glossary_admin_audit_v2(filters jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := nullif(filters->>'userId', '')::uuid;
  v_action text := nullif(filters->>'action', '');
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
        'beforeSnapshot', l.before_snapshot,
        'afterSnapshot', l.after_snapshot,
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
revoke all on function public.glossary_admin_audit_v2(jsonb) from public, anon, authenticated;
grant execute on function public.glossary_admin_audit_v2(jsonb) to authenticated;

-- 13. Granular server-side member upsert helper (updates permission_overrides, per-grant permissions,
-- and increments glossary_state revision so active browser sessions synchronize updated permissions).
create function glossary_private.admin_upsert_member_v2(
  p_actor uuid,
  p_user_id uuid,
  p_display_name text,
  p_role text,
  p_must_change boolean,
  p_permission_overrides jsonb,
  p_grants jsonb,
  p_action text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  g jsonb;
  clean_name text := glossary_private.canonical(p_display_name);
  clean_overrides jsonb := case when p_role = 'admin' then '{}'::jsonb else coalesce(p_permission_overrides, '{}'::jsonb) end;
  grant_perms jsonb;
  stamp timestamptz := clock_timestamp();
  grant_count integer := 0;
  custom_grants integer := 0;
begin
  if p_role not in ('admin', 'project_manager', 'translator') then
    raise exception 'Invalid role';
  end if;
  if length(clean_name) not between 1 and 120 or not glossary_private.valid_field(clean_name) then
    raise check_violation using message = 'Invalid display name';
  end if;
  if not glossary_private.valid_permission_map(clean_overrides, false) then
    raise check_violation using message = 'Invalid permission overrides';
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
      user_id, active, role, display_name, must_change_password, permission_overrides,
      suspended_at, created_at, updated_at
    )
    values (
      p_user_id, true, p_role, clean_name, coalesce(p_must_change, true), clean_overrides,
      null, stamp, stamp
    );
  else
    update public.provisioned_members
    set role = p_role,
        display_name = clean_name,
        permission_overrides = clean_overrides,
        updated_at = stamp
    where user_id = p_user_id;
    if not found then
      raise exception 'User not found';
    end if;
  end if;

  delete from public.member_grants where user_id = p_user_id;
  if p_role in ('translator', 'project_manager') and p_grants is not null then
    for g in select value from jsonb_array_elements(p_grants) loop
      grant_perms := coalesce(g->'permissions', '{}'::jsonb);
      if not glossary_private.valid_permission_map(grant_perms, true) then
        raise check_violation using message = 'Invalid scope permissions';
      end if;
      if grant_perms <> '{}'::jsonb then
        custom_grants := custom_grants + 1;
      end if;
      insert into public.member_grants(
        user_id, account_id, product_id, source_locale, target_locale, permissions, created_by
      )
      values (
        p_user_id,
        (g->>'accountId')::uuid,
        nullif(g->>'productId', '')::uuid,
        nullif(g->>'sourceLocale', ''),
        nullif(g->>'targetLocale', ''),
        grant_perms,
        p_actor
      )
      on conflict (user_id, account_id, product_id, source_locale, target_locale)
      do update set permissions = excluded.permissions;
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
      'grantCount', case when p_role = 'admin' then 0 else grant_count end,
      'customPermissions', (clean_overrides <> '{}'::jsonb or custom_grants > 0),
      'permissionOverrides', clean_overrides
    ),
    stamp
  );

  -- Notify active sessions via global workspace revision so permission changes sync cleanly.
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
end $$;
revoke all on function glossary_private.admin_upsert_member_v2(uuid, uuid, text, text, boolean, jsonb, jsonb, text)
  from public, anon, authenticated;

-- Keep legacy 7-arg admin_upsert_member delegating cleanly to v2 for backward compatibility.
create or replace function glossary_private.admin_upsert_member(
  p_actor uuid,
  p_user_id uuid,
  p_display_name text,
  p_role text,
  p_must_change boolean,
  p_grants jsonb,
  p_action text
) returns void language sql security definer set search_path = '' as $$
  select glossary_private.admin_upsert_member_v2(
    p_actor, p_user_id, p_display_name, p_role, p_must_change, '{}'::jsonb, p_grants, p_action
  )
$$;

create function public.admin_upsert_member_v2(
  p_actor uuid, p_user_id uuid, p_display_name text, p_role text,
  p_must_change boolean, p_permission_overrides jsonb, p_grants jsonb, p_action text
) returns void language sql security invoker set search_path = '' as $$
  select glossary_private.admin_upsert_member_v2(
    p_actor, p_user_id, p_display_name, p_role, p_must_change, p_permission_overrides, p_grants, p_action
  )
$$;
revoke all on function public.admin_upsert_member_v2(uuid, uuid, text, text, boolean, jsonb, jsonb, text)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function
      glossary_private.admin_upsert_member_v2(uuid, uuid, text, text, boolean, jsonb, jsonb, text),
      public.admin_upsert_member_v2(uuid, uuid, text, text, boolean, jsonb, jsonb, text)
    to service_role;
  end if;
end $$;

commit;
