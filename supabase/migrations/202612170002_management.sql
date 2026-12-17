begin;
-- One RPC transaction. Lock the reviewed workspace once, then reuse every M1
-- write invariant, including history, membership, active parents and uniqueness.
create function glossary_private.batch(op text, context jsonb, items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  version bigint;
  acct uuid := (context->>'accountId')::uuid;
  filter_id uuid := (context->>'productId')::uuid;
  dest uuid := (context->>'destination')::uuid;
  input jsonb;
  current_entry public.glossary_entries;
  payload jsonb;
  n integer := 0;
begin
  if not glossary_private.is_member() then raise insufficient_privilege using message='Membership required'; end if;
  if op is null or op not in ('create','move','archive','restore')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 1000
    or octet_length(items::text)>8388608 or (op='move' and not context ? 'destination')
    then raise exception 'Invalid batch'; end if;
  select revision into strict version from public.glossary_state for update;
  if version is distinct from (context->>'revision')::bigint then raise exception 'Stale revision'; end if;
  if filter_id is not null and not exists(select from public.products where id=filter_id and account_id=acct and archived_at is null)
    then raise exception 'Inactive scope'; end if;
  for input in select value from jsonb_array_elements(items) loop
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
    perform glossary_private.mutate('term',case when op='move' then 'edit' else op end,
      payload || jsonb_build_object('reviewedRevision',case when context->>'reviewed'='true' then version+n end));
    n:=n+1;
  end loop;
  return n;
end $$;

create function public.glossary_batch(op text, context jsonb, items jsonb)
returns integer language sql security invoker set search_path='' as $$
  select glossary_private.batch(op,context,items)
$$;

-- RLS also applies to history and archived rows. No membership table access.
create function public.glossary_records(context jsonb)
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
    ) r),'[]');
  end if;
  if term is not null then
    return coalesce((select jsonb_agg(jsonb_build_object('revision',h.revision,'operation',operation,
      'at',changed_at,'actor',actor_id,'source',snapshot->>'source','target',snapshot->>'target',
      'notes',snapshot->>'notes','scope',coalesce(p.name,'General')) order by h.revision desc)
      from public.entry_history h join public.glossary_entries e on e.id=h.entry_id
      left join public.products p on p.id=(snapshot->>'product_id')::uuid
      where e.id=term and e.account_id=acct and e.source_locale=context->>'sourceLocale'
      and e.target_locale=context->>'targetLocale' and (product is null or e.product_id is null or e.product_id=product)),'[]');
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'revision',e.revision,
    'source',e.source,'target',e.target,'notes',e.notes,'productId',e.product_id,
    'scope',coalesce(p.name,'General'),'at',e.archived_at,'inactive',p.archived_at is not null)
    order by e.archived_at desc) from public.glossary_entries e left join public.products p on p.id=e.product_id
    where e.account_id=acct and e.source_locale=context->>'sourceLocale' and e.target_locale=context->>'targetLocale'
    and e.archived_at is not null and (product is null or e.product_id is null or e.product_id=product)),'[]');
end $$;
revoke all on function glossary_private.batch(text,jsonb,jsonb), public.glossary_batch(text,jsonb,jsonb),
  public.glossary_records(jsonb) from public, anon, authenticated;
grant execute on function glossary_private.batch(text,jsonb,jsonb), public.glossary_batch(text,jsonb,jsonb),
  public.glossary_records(jsonb) to authenticated;
commit;
