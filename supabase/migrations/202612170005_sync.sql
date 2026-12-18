begin;
-- Small authenticated heartbeat. RLS hides the singleton after revocation.
create function public.glossary_revision() returns bigint
language plpgsql stable security invoker set search_path='' as $$
declare version bigint;
begin
  select revision into version from public.glossary_state;
  if not found then raise insufficient_privilege using message='Membership required'; end if;
  return version;
end $$;
revoke all on function public.glossary_revision() from public, anon;
grant execute on function public.glossary_revision() to authenticated;

-- One RPC transaction. Lock the reviewed workspace once, then reuse every M1
-- write invariant, including history, membership, active parents and uniqueness.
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
  -- Compare parsed UUIDs so alternate spellings cannot repeat a row.
  if op <> 'create' and
     (select count(distinct (value->>'id')::uuid) from jsonb_array_elements(items)) <> jsonb_array_length(items)
    then raise exception 'Each batch entry must have a distinct ID'; end if;
  if filter_id is not null and not exists(select from public.products where id=filter_id and account_id=acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  if op='move' then
    select array_agg((value->>'id')::uuid order by ordinality) into pending
      from jsonb_array_elements(items) with ordinality;
  end if;
  -- Only creates need base-first processing. Preserve order within each
  -- group and keep the supplied values intact for identity and history.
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
        then raise exception 'Invalid batch'; end if;
      payload := input - 'id' - 'revision';
    else
      select * into current_entry from public.glossary_entries
        where id=(input->>'id')::uuid and revision=(input->>'revision')::integer
        and account_id=acct and source_locale=context->>'sourceLocale' and target_locale=context->>'targetLocale'
        and (filter_id is null or product_id is null or product_id=filter_id);
      if not found then raise exception 'Stale revision'; end if;
      payload := jsonb_build_object('id',current_entry.id,'revision',current_entry.revision,
        'accountId',acct,'sourceLocale',current_entry.source_locale,'targetLocale',current_entry.target_locale,
        'source',current_entry.source,'target',current_entry.target,'notes',current_entry.notes,'productId',dest);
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
commit;
