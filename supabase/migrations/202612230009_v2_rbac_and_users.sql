-- User Glossary V2 / M2.4 — Role-Based Access Control, Scoped Grants,
-- Mandatory First-Login Password Enforcement, Last-Admin Protection,
-- Contributor Display Names, Admin Audit Log, and Non-Recursive Scoped RLS.
--
-- CRITICAL SECURITY RULE (D-V2-11):
-- This migration NEVER automatically promotes existing V1 users to 'admin'.
-- On a populated V1 database, operators MUST populate
-- glossary_private.v2_role_assignments for every active existing user
-- (including at least one explicit active 'admin') before running 009;
-- otherwise the transaction aborts cleanly without mutating data.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.provisioned_members, public.accounts, public.products,
  public.categories, public.language_pairs, public.glossary_entries in share row exclusive mode;

-- 1. Extend provisioned_members (remains zero client table grants).
alter table public.provisioned_members
  add column role text null check (role in ('admin', 'project_manager', 'translator')),
  add column display_name text not null default '' check (
    length(display_name) <= 120 and glossary_private.valid_field(display_name)
  ),
  add column must_change_password boolean not null default false,
  add column suspended_at timestamptz null,
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();

revoke all on public.provisioned_members from public, anon, authenticated;

-- 2. Explicit cutover role-assignment staging table (private schema, zero client grants).
create table if not exists glossary_private.v2_role_assignments (
  user_id uuid primary key references public.provisioned_members(user_id) on delete cascade,
  role text not null check (role in ('admin', 'project_manager', 'translator')),
  display_name text not null default '' check (
    length(display_name) <= 120 and glossary_private.valid_field(display_name)
  ),
  assigned_at timestamptz not null default now()
);
revoke all on glossary_private.v2_role_assignments from public, anon, authenticated;

-- Apply explicit verified assignments and enforce zero auto-admin promotion on populated DBs.
do $$
declare
  total_members integer;
  unassigned_active integer;
  active_admins integer;
begin
  update public.provisioned_members m
  set role = a.role,
      display_name = case when btrim(a.display_name) <> '' then btrim(a.display_name) else m.display_name end,
      updated_at = clock_timestamp()
  from glossary_private.v2_role_assignments a
  where m.user_id = a.user_id;

  select count(*) into total_members from public.provisioned_members;
  if total_members > 0 then
    select count(*) into unassigned_active
    from public.provisioned_members
    where active = true and role is null;
    if unassigned_active > 0 then
      raise exception 'Explicit V2 role assignment required in glossary_private.v2_role_assignments for all % active V1 user(s) before migration 009. Automatic Admin promotion is prohibited.', unassigned_active;
    end if;

    select count(*) into active_admins
    from public.provisioned_members
    where active = true and role = 'admin';
    if active_admins = 0 then
      raise exception 'At least one active Admin must be explicitly assigned in glossary_private.v2_role_assignments before migration 009.';
    end if;

    -- Already-inactive legacy members receive least-privilege 'translator' while remaining suspended.
    update public.provisioned_members
    set role = 'translator',
        suspended_at = coalesce(suspended_at, clock_timestamp()),
        updated_at = clock_timestamp()
    where active = false and role is null;
  end if;
end $$;

alter table public.provisioned_members
  alter column role set default 'translator',
  alter column role set not null;

-- 3. Database-level last active administrator protection trigger.
create function glossary_private.guard_last_admin() returns trigger
language plpgsql set search_path = '' as $$
declare
  remaining_admins integer;
begin
  if tg_op = 'DELETE' then
    if old.active and old.role = 'admin' then
      select count(*) into remaining_admins
      from public.provisioned_members
      where active = true and role = 'admin' and user_id <> old.user_id;
      if remaining_admins = 0 then
        raise exception 'Last active administrator cannot be removed or suspended';
      end if;
    end if;
    return old;
  elsif tg_op = 'UPDATE' then
    if old.active and old.role = 'admin' and (not new.active or new.role <> 'admin') then
      select count(*) into remaining_admins
      from public.provisioned_members
      where active = true and role = 'admin' and user_id <> old.user_id;
      if remaining_admins = 0 then
        raise exception 'Last active administrator cannot be removed or suspended';
      end if;
    end if;
    return new;
  end if;
  return new;
end $$;
revoke all on function glossary_private.guard_last_admin() from public, anon, authenticated;

create trigger provisioned_members_guard_last_admin
  before update or delete on public.provisioned_members
  for each row execute function glossary_private.guard_last_admin();

-- 4. Scoped access grants table (Account -> Product -> Language pair; zero client table grants).
create table public.member_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.provisioned_members(user_id) on delete cascade,
  account_id uuid not null references public.accounts(id),
  product_id uuid null,
  foreign key (account_id, product_id) references public.products(account_id, id),
  source_locale text null check (
    source_locale is null or source_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'
  ),
  target_locale text null check (
    target_locale is null or target_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$'
  ),
  check ((source_locale is null) = (target_locale is null)),
  check (source_locale is null or source_locale <> target_locale),
  created_at timestamptz not null default now(),
  created_by uuid null
);
create unique index member_grants_unique on public.member_grants (
  user_id, account_id, product_id, source_locale, target_locale
) nulls not distinct;
create index member_grants_user_acct on public.member_grants (user_id, account_id);

alter table public.member_grants enable row level security;
revoke all on public.member_grants from public, anon, authenticated;

-- 5. User administration audit log (Admin read-only via RLS; zero client write grants).
create table public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  target_user_id uuid null,
  action text not null check (
    action in (
      'create_user',
      'update_user',
      'reset_password',
      'suspend_user',
      'reactivate_user',
      'complete_password_change'
    )
  ),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from public, anon, authenticated;

-- 6. Non-recursive SECURITY DEFINER authorization helpers (all search_path = '').
-- is_authenticated_member: active non-anonymous member (allows password-change gate check ONLY).
create function glossary_private.is_authenticated_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists(
      select 1 from public.provisioned_members m
      where m.user_id = auth.uid() and m.active = true
    )
$$;
revoke all on function glossary_private.is_authenticated_member() from public, anon, authenticated;

-- is_member: active non-anonymous member who has completed mandatory password change!
create or replace function glossary_private.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists(
      select 1 from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and m.must_change_password = false
    )
$$;
revoke all on function glossary_private.is_member() from public, anon, authenticated;

create function glossary_private.caller_role() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then null
    else (
      select m.role from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and m.must_change_password = false
    )
  end
$$;
revoke all on function glossary_private.caller_role() from public, anon, authenticated;

create function glossary_private.can_manage_catalog() returns boolean
language sql stable security definer set search_path = '' as $$
  select glossary_private.caller_role() in ('admin', 'project_manager')
$$;
revoke all on function glossary_private.can_manage_catalog() from public, anon, authenticated;

create function glossary_private.can_read_account(p_account uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then true
    when 'translator' then exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid() and g.account_id = p_account
    )
    else false
  end
$$;
revoke all on function glossary_private.can_read_account(uuid) from public, anon, authenticated;

create function glossary_private.can_read_product(p_account uuid, p_product uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then true
    when 'translator' then exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (g.product_id is null or g.product_id = p_product)
    )
    else false
  end
$$;
revoke all on function glossary_private.can_read_product(uuid, uuid) from public, anon, authenticated;

-- Account-wide (p_product IS NULL) entries/pairs are readable by any Translator assigned
-- to that account + matching language pair (All-scope inheritance), while other products remain isolated.
create function glossary_private.can_read_entry(
  p_account uuid, p_product uuid, p_src text, p_dst text
) returns boolean
language sql stable security definer set search_path = '' as $$
  select case glossary_private.caller_role()
    when 'admin' then true
    when 'project_manager' then true
    when 'translator' then exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (p_product is null or g.product_id is null or g.product_id = p_product)
        and (g.source_locale is null or (g.source_locale = p_src and g.target_locale = p_dst))
    )
    else false
  end
$$;
revoke all on function glossary_private.can_read_entry(uuid, uuid, text, text) from public, anon, authenticated;

-- Translator write scope: product-specific grant allows writing ONLY to that product (never account-wide All),
-- while an account-wide grant (g.product_id IS NULL) allows writing to All and any product in that account.
create function glossary_private.can_write_translator_scope(
  p_account uuid, p_product uuid, p_src text, p_dst text
) returns boolean
language sql stable security definer set search_path = '' as $$
  select glossary_private.caller_role() = 'translator'
    and exists(
      select 1 from public.member_grants g
      where g.user_id = auth.uid()
        and g.account_id = p_account
        and (g.product_id is null or (p_product is not null and g.product_id = p_product))
        and (g.source_locale is null or (g.source_locale = p_src and g.target_locale = p_dst))
    )
$$;
revoke all on function glossary_private.can_write_translator_scope(uuid, uuid, text, text)
  from public, anon, authenticated;

-- Resolve non-PII contributor display name strictly for active workspace members (never emails or UUIDs).
create function glossary_private.actor_display_name(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when glossary_private.is_member() then (
      select nullif(btrim(m.display_name), '')
      from public.provisioned_members m
      where m.user_id = p_user
    )
    else null
  end
$$;
revoke all on function glossary_private.actor_display_name(uuid) from public, anon, authenticated;

-- Grant execute strictly on read-only RLS/display helpers required by SECURITY INVOKER views & policies.
grant execute on function
  glossary_private.is_member(),
  glossary_private.caller_role(),
  glossary_private.can_manage_catalog(),
  glossary_private.can_read_account(uuid),
  glossary_private.can_read_product(uuid, uuid),
  glossary_private.can_read_entry(uuid, uuid, text, text),
  glossary_private.actor_display_name(uuid)
to authenticated;

-- 7. Tighten RLS policies across all exposed tables (non-recursive).
drop policy member_read on public.accounts;
create policy scoped_read on public.accounts
  for select to authenticated
  using ((select glossary_private.can_read_account(id)));

drop policy member_read on public.products;
create policy scoped_read on public.products
  for select to authenticated
  using ((select glossary_private.can_read_product(account_id, id)));

drop policy member_read on public.language_pairs;
create policy scoped_read on public.language_pairs
  for select to authenticated
  using ((select glossary_private.can_read_entry(account_id, product_id, source_locale, target_locale)));

drop policy member_read on public.glossary_entries;
create policy scoped_read on public.glossary_entries
  for select to authenticated
  using ((select glossary_private.can_read_entry(account_id, product_id, source_locale, target_locale)));

drop policy member_read on public.entry_history;
create policy scoped_read on public.entry_history
  for select to authenticated
  using (exists(
    select 1 from public.glossary_entries e
    where e.id = entry_history.entry_id
      and (select glossary_private.can_read_entry(e.account_id, e.product_id, e.source_locale, e.target_locale))
  ));

grant select on public.admin_audit_log to authenticated;
create policy admin_read on public.admin_audit_log
  for select to authenticated
  using ((select glossary_private.caller_role()) = 'admin');

commit;
