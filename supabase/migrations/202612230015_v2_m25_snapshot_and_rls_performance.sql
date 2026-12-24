-- User Glossary V2 / M2.5 — Snapshot, Export & Scoped RLS Performance Optimization
--
-- Eliminates:
--   1. O(N) per-row SECURITY DEFINER auth.sessions / provisioned_members lookups
--      in glossary_snapshot_v2, glossary_export_snapshot_v2, and scoped_read RLS.
--   2. Redundant full-table scan of public.glossary_entries inside glossary_snapshot_v2's
--      languagePairs projection (reads directly from RLS-protected public.language_pairs).
--   3. Binary jsonb_agg(... order by e.id) external disk sorting and double JSONB
--      serialization across 25,000 rows by streaming json_agg(json_build_object(...)).
--
-- Append-only migration preserving migrations 001-014, granular RBAC, session/JWT
-- revocation, pg-safeupdate WHERE predicates, empty search_path, and legacy V1 cutover.
begin;
lock table public.glossary_state in exclusive mode;

-- 1. Partial covering index for fast active language-pair & scoped snapshot scans.
create index if not exists active_scope_pair_lookup
  on public.glossary_entries (account_id, source_locale, target_locale, product_id)
  where archived_at is null;

-- Defensively ensure every active glossary_entries pair is registered in public.language_pairs.
insert into public.language_pairs (account_id, product_id, source_locale, target_locale)
select distinct e.account_id, e.product_id, e.source_locale, e.target_locale
from public.glossary_entries e
join public.accounts a on a.id = e.account_id and a.archived_at is null
left join public.products p on p.id = e.product_id
where e.archived_at is null and (e.product_id is null or p.archived_at is null)
on conflict do nothing;

-- 2. Single-call display-name lookup table helper (verifies active unrevoked member ONCE per query).
create or replace function glossary_private.member_display_names()
returns table(user_id uuid, display_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not glossary_private.is_member() then
    return;
  end if;
  return query
    select m.user_id, nullif(btrim(m.display_name), '')
    from public.provisioned_members m;
end $$;
revoke all on function glossary_private.member_display_names() from public, anon, authenticated;
grant execute on function glossary_private.member_display_names() to authenticated;

-- 3. Single-call caller grants helper (verifies active unrevoked member ONCE per query).
create or replace function glossary_private.caller_grants_for_read()
returns table(
  account_id uuid,
  product_id uuid,
  source_locale text,
  target_locale text,
  can_view boolean,
  can_restore boolean,
  can_export boolean
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not glossary_private.is_member() then
    return;
  end if;
  return query
    select
      g.account_id,
      g.product_id,
      g.source_locale,
      g.target_locale,
      glossary_private.grant_has_perm(g.permissions, 'viewGlossary') as can_view,
      glossary_private.grant_has_perm(g.permissions, 'restoreArchivedEntry') as can_restore,
      glossary_private.grant_has_perm(g.permissions, 'exportGlossary') as can_export
    from public.member_grants g
    where g.user_id = auth.uid();
end $$;
revoke all on function glossary_private.caller_grants_for_read() from public, anon, authenticated;
grant execute on function glossary_private.caller_grants_for_read() to authenticated;

-- 4. InitPlan-friendly scoped_read RLS policies (evaluates caller_role & auth.sessions ONCE per query).
drop policy if exists scoped_read on public.glossary_entries;
create policy scoped_read on public.glossary_entries
  for select to authenticated
  using (
    case (select glossary_private.caller_role())
      when 'admin' then true
      when 'project_manager' then
        (
          archived_at is null and (
            (select glossary_private.has_global_permission('viewGlossary'))
            or exists (
              select 1 from glossary_private.caller_grants_for_read() g
              where g.can_view
                and g.account_id = glossary_entries.account_id
                and (glossary_entries.product_id is null or g.product_id is null or g.product_id = glossary_entries.product_id)
                and (g.source_locale is null or (g.source_locale = glossary_entries.source_locale and g.target_locale = glossary_entries.target_locale))
            )
          )
        )
        or (
          archived_at is not null and (
            (select glossary_private.has_global_permission('restoreArchivedEntry'))
            or exists (
              select 1 from glossary_private.caller_grants_for_read() g
              where g.can_view and g.can_restore
                and g.account_id = glossary_entries.account_id
                and (glossary_entries.product_id is null or g.product_id is null or g.product_id = glossary_entries.product_id)
                and (g.source_locale is null or (g.source_locale = glossary_entries.source_locale and g.target_locale = glossary_entries.target_locale))
            )
          )
        )
      when 'translator' then
        (
          archived_at is null and exists (
            select 1 from glossary_private.caller_grants_for_read() g
            where g.can_view
              and g.account_id = glossary_entries.account_id
              and (glossary_entries.product_id is null or g.product_id is null or g.product_id = glossary_entries.product_id)
              and (g.source_locale is null or (g.source_locale = glossary_entries.source_locale and g.target_locale = glossary_entries.target_locale))
          )
        )
        or (
          archived_at is not null and exists (
            select 1 from glossary_private.caller_grants_for_read() g
            where g.can_view and g.can_restore
              and g.account_id = glossary_entries.account_id
              and (glossary_entries.product_id is null or g.product_id is null or g.product_id = glossary_entries.product_id)
              and (g.source_locale is null or (g.source_locale = glossary_entries.source_locale and g.target_locale = glossary_entries.target_locale))
          )
        )
      else false
    end
  );

drop policy if exists scoped_read on public.language_pairs;
create policy scoped_read on public.language_pairs
  for select to authenticated
  using (
    case (select glossary_private.caller_role())
      when 'admin' then true
      when 'project_manager' then
        (select glossary_private.has_global_permission('viewGlossary'))
        or exists (
          select 1 from glossary_private.caller_grants_for_read() g
          where g.can_view
            and g.account_id = language_pairs.account_id
            and (language_pairs.product_id is null or g.product_id is null or g.product_id = language_pairs.product_id)
            and (g.source_locale is null or (g.source_locale = language_pairs.source_locale and g.target_locale = language_pairs.target_locale))
        )
      when 'translator' then
        exists (
          select 1 from glossary_private.caller_grants_for_read() g
          where g.can_view
            and g.account_id = language_pairs.account_id
            and (language_pairs.product_id is null or g.product_id is null or g.product_id = language_pairs.product_id)
            and (g.source_locale is null or (g.source_locale = language_pairs.source_locale and g.target_locale = language_pairs.target_locale))
        )
      else false
    end
  );

-- 5. Optimize glossary_snapshot_v2: streaming json_agg + direct language_pairs scan.
drop function if exists public.glossary_snapshot_v2(uuid, text, text);
create function public.glossary_snapshot_v2(p_account uuid, p_source text, p_target text)
returns json language plpgsql stable security invoker set search_path = '' as $$
declare
  selected uuid;
  can_cats boolean;
  entries_json json;
begin
  if not glossary_private.is_member() then
    raise insufficient_privilege using message = 'Membership required';
  end if;
  can_cats := glossary_private.has_global_permission('manageCategories');
  select id into selected from public.accounts where archived_at is null
    order by (id = p_account) desc, name, id limit 1;

  with names as materialized (
    select user_id, display_name from glossary_private.member_display_names()
  )
  select coalesce(json_agg(json_build_object(
    'id', e.id, 'accountId', e.account_id, 'productId', e.product_id, 'categoryId', e.category_id,
    'sourceLocale', e.source_locale, 'targetLocale', e.target_locale, 'source', e.source, 'target', e.target,
    'partOfSpeech', e.part_of_speech, 'provenance', e.provenance, 'examples', e.examples, 'notes', e.notes,
    'revision', e.revision, 'createdAt', e.created_at, 'createdBy', e.created_by,
    'createdByName', cn.display_name,
    'updatedAt', e.updated_at, 'updatedBy', e.updated_by,
    'updatedByName', un.display_name
  )), '[]'::json)
  into entries_json
  from public.glossary_entries e
  left join names cn on cn.user_id = e.created_by
  left join names un on un.user_id = e.updated_by
  where e.account_id = selected
    and e.source_locale = p_source
    and e.target_locale = p_target
    and e.archived_at is null;

  return json_build_object(
    'accountId', selected,
    'accounts', coalesce((select json_agg(a order by name, id) from public.accounts a where archived_at is null), '[]'::json),
    'products', coalesce((select json_agg(p order by name, id) from public.products p where account_id = selected and archived_at is null), '[]'::json),
    'categories', coalesce((select json_agg(json_build_object(
      'id', c.id, 'name', c.name, 'notes', c.notes, 'isDefault', c.is_default, 'revision', c.revision
    ) order by c.is_default desc, c.name, c.id) from public.categories c where c.archived_at is null), '[]'::json),
    'archivedCategories', case when can_cats then coalesce((select json_agg(json_build_object(
      'id', c.id, 'name', c.name
    ) order by c.name, c.id) from public.categories c where c.archived_at is not null), '[]'::json) else '[]'::json end,
    'languagePairs', coalesce((
      select json_agg(json_build_object(
        'accountId', lp.account_id,
        'productId', lp.product_id,
        'sourceLocale', lp.source_locale,
        'targetLocale', lp.target_locale
      ) order by lp.source_locale, lp.target_locale, lp.product_id nulls first)
      from (
        select distinct lp0.account_id, lp0.product_id, lp0.source_locale, lp0.target_locale
        from public.language_pairs lp0
        left join public.products p on p.id = lp0.product_id
        where lp0.account_id = selected
          and lp0.archived_at is null
          and (lp0.product_id is null or p.archived_at is null)
      ) lp
    ), '[]'::json),
    'entries', entries_json,
    'revision', (select revision from public.glossary_state),
    'changedAt', (select changed_at from public.glossary_state)
  );
end $$;
revoke all on function public.glossary_snapshot_v2(uuid, text, text) from public, anon, authenticated;
grant execute on function public.glossary_snapshot_v2(uuid, text, text) to authenticated;

-- 6. Optimize glossary_export_snapshot_v2: streaming json_agg + materialized grants CTE.
drop function if exists public.glossary_export_snapshot_v2(uuid, uuid, text, text);
create function public.glossary_export_snapshot_v2(
  p_account uuid, p_product uuid, p_source text, p_target text
) returns json language plpgsql stable security invoker set search_path = '' as $$
declare
  c_role text := glossary_private.caller_role();
  selected uuid;
  can_export_scope boolean;
  global_export boolean;
  entries_json json;
begin
  if c_role is null then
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

  global_export := (c_role = 'admin') or (
    c_role = 'project_manager'
    and glossary_private.has_global_permission('viewGlossary')
    and glossary_private.has_global_permission('exportGlossary')
  );

  with names as materialized (
    select user_id, display_name from glossary_private.member_display_names()
  ),
  grants as materialized (
    select account_id, product_id, source_locale, target_locale
    from glossary_private.caller_grants_for_read()
    where can_view and can_export
  )
  select coalesce(json_agg(json_build_object(
    'id', e.id, 'accountId', e.account_id, 'productId', e.product_id, 'categoryId', e.category_id,
    'sourceLocale', e.source_locale, 'targetLocale', e.target_locale, 'source', e.source, 'target', e.target,
    'partOfSpeech', e.part_of_speech, 'provenance', e.provenance, 'examples', e.examples, 'notes', e.notes,
    'revision', e.revision, 'createdAt', e.created_at, 'createdBy', e.created_by,
    'createdByName', cn.display_name,
    'updatedAt', e.updated_at, 'updatedBy', e.updated_by,
    'updatedByName', un.display_name
  )), '[]'::json)
  into entries_json
  from public.glossary_entries e
  left join names cn on cn.user_id = e.created_by
  left join names un on un.user_id = e.updated_by
  where e.account_id = selected
    and e.source_locale = p_source
    and e.target_locale = p_target
    and e.archived_at is null
    and (p_product is null or e.product_id is null or e.product_id = p_product)
    and (
      global_export
      or exists (
        select 1 from grants g
        where g.account_id = e.account_id
          and (e.product_id is null or g.product_id is null or g.product_id = e.product_id)
          and (g.source_locale is null or (g.source_locale = e.source_locale and g.target_locale = e.target_locale))
      )
    );

  return json_build_object(
    'accountId', selected,
    'accounts', coalesce((select json_agg(a order by name, id) from public.accounts a where archived_at is null), '[]'::json),
    'products', coalesce((select json_agg(p order by name, id) from public.products p where account_id = selected and archived_at is null), '[]'::json),
    'categories', coalesce((select json_agg(json_build_object(
      'id', c.id, 'name', c.name, 'notes', c.notes, 'isDefault', c.is_default, 'revision', c.revision
    ) order by c.is_default desc, c.name, c.id) from public.categories c where c.archived_at is null), '[]'::json),
    'entries', entries_json,
    'revision', (select revision from public.glossary_state),
    'changedAt', (select changed_at from public.glossary_state)
  );
end $$;
revoke all on function public.glossary_export_snapshot_v2(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.glossary_export_snapshot_v2(uuid, uuid, text, text) to authenticated;

-- 7. Optimize glossary_admin_audit_page_v2 for 40,000+ terminology_audit_log rows:
--    Eliminates 11 per-group array_agg(... order by created_at desc) sorts and full-table
--    glossary_entries joins before pagination by grouping lightweight columns first,
--    paginating to <= 100 groups, and enriching only the winning page items via indexed lookups.
create index if not exists term_audit_batch_created_idx
  on public.terminology_audit_log (batch_id, created_at desc, id desc)
  where batch_id is not null;

create index if not exists term_audit_group_scan_idx
  on public.terminology_audit_log (created_at desc, id desc)
  include (batch_id, action, operation_source, account_id, actor_id, product_name);

create or replace function public.glossary_admin_audit_page_v2(filters jsonb default '{}'::jsonb)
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

  with grouped as (
    select
      coalesce(l.batch_id, l.id) as group_key,
      l.batch_id,
      count(*)::integer as entry_count,
      max(l.created_at) as sort_at,
      min(l.id::text) as sort_id,
      max(l.id::text)::uuid as single_id,
      case when min(l.product_name) is not distinct from max(l.product_name)
        then min(l.product_name) else 'Multiple products' end as product_name,
      count(*) filter (where l.action = 'create')::integer as cnt_create,
      count(*) filter (where l.action = 'edit')::integer as cnt_edit,
      count(*) filter (where l.action = 'archive')::integer as cnt_archive,
      count(*) filter (where l.action = 'restore')::integer as cnt_restore,
      count(*) filter (where l.action = 'permanent_delete')::integer as cnt_permanent_delete
    from public.terminology_audit_log l
    left join public.provisioned_members m on v_q is not null and m.user_id = l.actor_id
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
        when c.batch_id is not null and c.entry_count > 1 then (
          select jsonb_build_object(
            'kind', 'batch',
            'id', c.batch_id,
            'batchId', c.batch_id,
            'operationSource', head.operation_source,
            'entryCount', c.entry_count,
            'actionCounts', jsonb_build_object(
              'create', c.cnt_create,
              'edit', c.cnt_edit,
              'archive', c.cnt_archive,
              'restore', c.cnt_restore,
              'permanent_delete', c.cnt_permanent_delete
            ),
            'createdAt', c.sort_at,
            'actorId', head.actor_id,
            'actorName', coalesce(nullif(btrim(hm.display_name), ''), 'Team member'),
            'actorRole', hm.role,
            'accountId', head.account_id,
            'accountName', head.account_name,
            'productName', c.product_name,
            'sourceLocale', head.source_locale,
            'targetLocale', head.target_locale,
            'sampleSources', coalesce((
              select jsonb_agg(s.source_text)
              from (
                select l2.source_text
                from public.terminology_audit_log l2
                left join public.provisioned_members m2 on v_q is not null and m2.user_id = l2.actor_id
                where l2.batch_id = c.batch_id
                  and (v_actor is null or l2.actor_id = v_actor)
                  and (v_action is null or l2.action = v_action)
                  and (v_op_source is null or l2.operation_source = v_op_source)
                  and (v_account is null or l2.account_id = v_account)
                  and (v_from is null or l2.created_at >= v_from)
                  and (v_to is null or l2.created_at <= v_to)
                  and (
                    v_q is null
                    or l2.source_text ilike '%' || v_q || '%'
                    or l2.target_text ilike '%' || v_q || '%'
                    or l2.account_name ilike '%' || v_q || '%'
                    or l2.product_name ilike '%' || v_q || '%'
                    or coalesce(m2.display_name, '') ilike '%' || v_q || '%'
                    or coalesce(l2.before_snapshot->>'notes', '') ilike '%' || v_q || '%'
                    or coalesce(l2.after_snapshot->>'notes', '') ilike '%' || v_q || '%'
                  )
                order by l2.created_at desc, l2.id desc
                limit 4
              ) s
            ), '[]'::jsonb)
          )
          from (
            select l1.*
            from public.terminology_audit_log l1
            left join public.provisioned_members m1 on v_q is not null and m1.user_id = l1.actor_id
            where l1.batch_id = c.batch_id
              and (v_actor is null or l1.actor_id = v_actor)
              and (v_action is null or l1.action = v_action)
              and (v_op_source is null or l1.operation_source = v_op_source)
              and (v_account is null or l1.account_id = v_account)
              and (v_from is null or l1.created_at >= v_from)
              and (v_to is null or l1.created_at <= v_to)
              and (
                v_q is null
                or l1.source_text ilike '%' || v_q || '%'
                or l1.target_text ilike '%' || v_q || '%'
                or l1.account_name ilike '%' || v_q || '%'
                or l1.product_name ilike '%' || v_q || '%'
                or coalesce(m1.display_name, '') ilike '%' || v_q || '%'
                or coalesce(l1.before_snapshot->>'notes', '') ilike '%' || v_q || '%'
                or coalesce(l1.after_snapshot->>'notes', '') ilike '%' || v_q || '%'
              )
            order by l1.created_at desc, l1.id desc
            limit 1
          ) head
          left join public.provisioned_members hm on hm.user_id = head.actor_id
        )
        else (
          select jsonb_build_object(
            'kind', 'entry',
            'id', l0.id,
            'entryId', l0.entry_id,
            'action', l0.action,
            'operationSource', l0.operation_source,
            'batchId', l0.batch_id,
            'createdAt', l0.created_at,
            'actorId', l0.actor_id,
            'actorName', coalesce(nullif(btrim(m0.display_name), ''), 'Team member'),
            'actorRole', m0.role,
            'accountId', l0.account_id,
            'accountName', l0.account_name,
            'productId', l0.product_id,
            'productName', l0.product_name,
            'sourceLocale', l0.source_locale,
            'targetLocale', l0.target_locale,
            'source', l0.source_text,
            'target', l0.target_text,
            'beforeSnapshot', glossary_private.enrich_term_snapshot(l0.before_snapshot),
            'afterSnapshot', glossary_private.enrich_term_snapshot(l0.after_snapshot),
            'currentState', case
              when e0.id is null then 'deleted'
              when e0.archived_at is not null then 'archived'
              else 'active'
            end,
            'currentRevision', e0.revision
          )
          from public.terminology_audit_log l0
          left join public.provisioned_members m0 on m0.user_id = l0.actor_id
          left join public.glossary_entries e0 on e0.id = l0.entry_id
          where l0.id = c.single_id
        )
      end
      order by c.sort_at desc, c.sort_id desc
    ), '[]'::jsonb)
  into v_total, v_items
  from counted c;

  if v_total = 0 and v_offset > 0 then
    select count(*) into v_total from (
      select coalesce(l.batch_id, l.id)
      from public.terminology_audit_log l
      left join public.provisioned_members m on v_q is not null and m.user_id = l.actor_id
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

commit;
