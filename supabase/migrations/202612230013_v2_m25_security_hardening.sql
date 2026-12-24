-- User Glossary V2 / M2.5 — Hosted Security Qualification Hardening
--
-- Fixes three release-blocking defects identified during M2.5 live hosted staging qualification:
-- 1. M25-BLOCK-01: Grant strictly read-only SELECT on public.provisioned_members,
--    public.member_grants, and public.admin_audit_log to service_role ONLY so the
--    server-side admin-users Edge Function can verify caller membership and list users
--    (public, anon, and authenticated remain strictly revoked).
-- 2. M25-BLOCK-02: Serialize concurrent last-active-admin mutations inside
--    glossary_private.guard_last_admin() using pg_advisory_xact_lock so concurrent
--    READ COMMITTED suspend/demote/delete requests can never leave zero active Admins.
-- 3. M25-BLOCK-03: Atomically revoke GoTrue auth.sessions and auth.refresh_tokens on
--    suspension and admin password reset, track tokens_valid_after, and verify active
--    session/iat inside is_authenticated_member(), is_member(), and caller_role() so
--    previously issued JWTs can never regain access even after reactivation or password change.
--
-- Append-only migration preserving migrations 001-012, pg-safeupdate WHERE predicates,
-- empty search_path, creator immutability, D-V2-11, and legacy V1 RPC rejection.
begin;
lock table public.glossary_state in exclusive mode;
lock table public.provisioned_members in share row exclusive mode;

-- 1. Track per-user token revocation cutoff on provisioned_members.
alter table public.provisioned_members
  add column if not exists tokens_valid_after timestamptz not null default to_timestamp(0);

-- 2. Strictly read-only SELECT for service_role ONLY (zero writes; public/anon/authenticated stay revoked).
revoke all on public.provisioned_members from public, anon, authenticated;
revoke all on public.member_grants from public, anon, authenticated;
revoke all on public.admin_audit_log from public, anon, authenticated;
grant select on public.admin_audit_log to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on public.provisioned_members, public.member_grants, public.admin_audit_log
      to service_role;
  end if;
end $$;

-- 3. Serialize concurrent last-active-admin protection across READ COMMITTED transactions.
create or replace function glossary_private.guard_last_admin() returns trigger
language plpgsql set search_path = '' as $$
declare
  remaining_admins integer;
begin
  if tg_op = 'DELETE' then
    if old.active and old.role = 'admin' then
      perform pg_catalog.pg_advisory_xact_lock(739104281, 1);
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
      perform pg_catalog.pg_advisory_xact_lock(739104281, 1);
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

-- 4. Atomic GoTrue session & refresh-token revocation helper (safe on minimal local test clusters too).
create or replace function glossary_private.revoke_user_sessions(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if pg_catalog.to_regclass('auth.refresh_tokens') is not null then
    execute 'delete from auth.refresh_tokens where user_id = $1' using p_user_id::text;
  end if;
  if pg_catalog.to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id = $1' using p_user_id;
  end if;
end $$;
revoke all on function glossary_private.revoke_user_sessions(uuid) from public, anon, authenticated;

-- 5. Verify the caller's JWT belongs to a live (unrevoked) GoTrue session or post-cutoff iat.
create or replace function glossary_private.jwt_not_revoked(
  p_user_id uuid,
  p_valid_after timestamptz
) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  claims jsonb;
  sid_text text;
  sid_uuid uuid;
  session_alive boolean;
  iat_num double precision;
begin
  if p_valid_after is null or p_valid_after <= to_timestamp(0) then
    return true;
  end if;
  claims := auth.jwt();
  if claims is null then
    return true;
  end if;

  sid_text := nullif(btrim(coalesce(claims->>'session_id', '')), '');
  if sid_text is not null and pg_catalog.to_regclass('auth.sessions') is not null then
    begin
      sid_uuid := sid_text::uuid;
    exception when others then
      return false;
    end;
    execute 'select exists(select 1 from auth.sessions where id = $1 and user_id = $2)'
      into session_alive
      using sid_uuid, p_user_id;
    return coalesce(session_alive, false);
  end if;

  if claims ? 'iat' and jsonb_typeof(claims->'iat') in ('number', 'string') then
    begin
      iat_num := (claims->>'iat')::double precision;
    exception when others then
      return false;
    end;
    if iat_num <= floor(extract(epoch from p_valid_after)) then
      return false;
    end if;
  end if;

  return true;
end $$;
revoke all on function glossary_private.jwt_not_revoked(uuid, timestamptz) from public, anon, authenticated;

-- 6. Enforce jwt_not_revoked inside all core membership & role helpers.
create or replace function glossary_private.is_authenticated_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists(
      select 1 from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and glossary_private.jwt_not_revoked(m.user_id, m.tokens_valid_after)
    )
$$;
revoke all on function glossary_private.is_authenticated_member() from public, anon, authenticated;

create or replace function glossary_private.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
    and exists(
      select 1 from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and m.must_change_password = false
        and glossary_private.jwt_not_revoked(m.user_id, m.tokens_valid_after)
    )
$$;
revoke all on function glossary_private.is_member() from public, anon, authenticated;
grant execute on function glossary_private.is_member() to authenticated;

create or replace function glossary_private.caller_role() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then null
    else (
      select m.role from public.provisioned_members m
      where m.user_id = auth.uid()
        and m.active = true
        and m.must_change_password = false
        and glossary_private.jwt_not_revoked(m.user_id, m.tokens_valid_after)
    )
  end
$$;
revoke all on function glossary_private.caller_role() from public, anon, authenticated;
grant execute on function glossary_private.caller_role() to authenticated;

-- 7. Update admin_set_status and admin_mark_password_reset to atomically revoke sessions
--    and advance tokens_valid_after in the same transaction.
create or replace function glossary_private.admin_set_status(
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
      tokens_valid_after = case when p_active then tokens_valid_after else stamp end,
      updated_at = stamp
  where user_id = p_user_id;
  if not found then
    raise exception 'User not found';
  end if;
  if not p_active then
    perform glossary_private.revoke_user_sessions(p_user_id);
  end if;
  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (
    p_actor,
    p_user_id,
    case when p_active then 'reactivate_user' else 'suspend_user' end,
    coalesce(p_details, '{}'::jsonb),
    stamp
  );
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
end $$;
revoke all on function glossary_private.admin_set_status(uuid, uuid, boolean, jsonb)
  from public, anon, authenticated;

create or replace function glossary_private.admin_mark_password_reset(
  p_actor uuid,
  p_user_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  update public.provisioned_members
  set must_change_password = true,
      tokens_valid_after = stamp,
      updated_at = stamp
  where user_id = p_user_id;
  if not found then
    raise exception 'User not found';
  end if;
  perform glossary_private.revoke_user_sessions(p_user_id);
  insert into public.admin_audit_log(actor_id, target_user_id, action, details, created_at)
  values (
    p_actor,
    p_user_id,
    'reset_password',
    jsonb_build_object('mustChangePassword', true, 'sessionsRevoked', true),
    stamp
  );
  update public.glossary_state set revision = revision + 1, changed_at = stamp where singleton = true;
end $$;
revoke all on function glossary_private.admin_mark_password_reset(uuid, uuid)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function
      glossary_private.admin_set_status(uuid, uuid, boolean, jsonb),
      glossary_private.admin_mark_password_reset(uuid, uuid)
      to service_role;
  end if;
end $$;

commit;
