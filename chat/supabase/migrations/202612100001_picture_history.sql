begin;
do $$
begin
  if pg_catalog.to_regprocedure('public.clean_web_search_metadata(jsonb)') is null then
    raise exception 'Picture history requires public.clean_web_search_metadata(jsonb). Apply migration 202611100001_web_search_metadata.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.get_chat_history_v2(uuid,integer,integer)') is null then
    raise exception 'Picture history requires public.get_chat_history_v2. Apply migration 202611110003_versioned_image_history_reads.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.save_chat_v2(uuid,jsonb,bigint,uuid,timestamptz)') is null then
    raise exception 'Picture history requires public.save_chat_v2. Apply migration 202611110004_versioned_image_history_writes.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.clean_chat_payload(jsonb)') is null or
    position('''bf16''' in pg_catalog.pg_get_functiondef('public.clean_chat_payload(jsonb)'::regprocedure)) > 0 or
    position('''4bit''' in pg_catalog.pg_get_functiondef('public.clean_chat_payload(jsonb)'::regprocedure)) = 0 then
    raise exception 'Picture history requires the 4-bit-only history cleaner. Apply migration 202612010001_4bit_only_history.sql before this migration.';
  end if;
end;
$$;
lock table public.chat_history_accounts in exclusive mode;
create or replace function public.clean_chat_payload(p jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare m jsonb; source jsonb; sources jsonb; web jsonb; image jsonb; messages jsonb := '[]'; clean jsonb;
begin
  if octet_length(convert_to(p::text,'UTF8'))>2100000 then raise exception 'Conversation payload too large'; end if;
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'messages') is distinct from 'array' or
    jsonb_typeof(p->'title') is distinct from 'string' or char_length(p->>'title') > 160 or
    jsonb_array_length(p->'messages') > 10000 then raise exception 'Invalid conversation'; end if;
  if coalesce(p->>'model','') not in ('4bit') then raise exception 'Unsupported conversation model'; end if;
  for m in select value from jsonb_array_elements(p->'messages') loop
    if jsonb_typeof(m->'id') is distinct from 'string' or coalesce(m->>'role','') not in ('user','assistant') or jsonb_typeof(m->'content') is distinct from 'string' then raise exception 'Invalid message'; end if;
    clean := jsonb_build_object('id',m->>'id','role',m->>'role','content',m->>'content');
    if m->>'role' = 'assistant' then
      if coalesce(m->>'model','') not in ('4bit') then raise exception 'Unsupported answer model'; end if;
      if coalesce(m->>'state','') not in ('complete','stopped','error') then raise exception 'Only terminal answers can be saved'; end if;
      clean := clean || jsonb_build_object('state',m->>'state');
      clean := clean || jsonb_build_object('model',m->>'model');
      if m->>'state' = 'error' then clean := clean || jsonb_build_object('note','The reply failed. Please retry.');
      elsif m->>'state' = 'stopped' then clean := clean || jsonb_build_object('note','You stopped this reply.'); end if;
      image := m->'generatedImage';
      if image->'version' = '3'::jsonb then
        if jsonb_typeof(image->'prompt') is distinct from 'string' or length(image->>'prompt') = 0 or length(image->>'prompt') > 2000 or
          image->>'prompt' ~ '^[[:space:]]|[[:space:]]$' or
          jsonb_build_array(image->'width',image->'height') not in ('[1024,1024]'::jsonb,'[832,1216]'::jsonb,'[1216,832]'::jsonb) or
          (image ? 'seed' and (jsonb_typeof(image->'seed') is distinct from 'number' or image->>'seed' !~ '^[0-9]{1,10}$' or (image->>'seed')::bigint > 4294967295)) or
          (image ? 'jobId' and (jsonb_typeof(image->'jobId') is distinct from 'string' or image->>'jobId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$')) then
          raise exception 'Invalid image metadata';
        end if;
        image := jsonb_build_object('version',3,'prompt',image->>'prompt','width',image->'width','height',image->'height') ||
          case when image ? 'seed' then jsonb_build_object('seed',image->'seed') else '{}'::jsonb end ||
          case when image ? 'jobId' then jsonb_build_object('jobId',image->>'jobId') else '{}'::jsonb end;
        clean := clean || jsonb_build_object('generatedImage',image);
      elsif image is not null and image <> 'null'::jsonb then
        if jsonb_typeof(image) is distinct from 'object' or (image->'version' is distinct from '1'::jsonb and image->'version' is distinct from '2'::jsonb) or
          (image->'version' = '1'::jsonb and image ? 'mode') or
          (image->'version' = '2'::jsonb and image->>'mode' is distinct from 'edit') or
          jsonb_typeof(image->'prompt') is distinct from 'string' or length(trim(image->>'prompt')) = 0 or length(image->>'prompt') > 2000 or
          coalesce(image->>'requestId','') !~ '^[a-zA-Z0-9_-]{1,128}$' or
          coalesce(image->>'status','') not in ('submitting','queued','generating','completed','failed','cancelled','expired') or
          (image ? 'jobId' and coalesce(image->>'jobId','') !~ '^[a-zA-Z0-9_-]{1,128}$') then raise exception 'Invalid image metadata'; end if;
        image := jsonb_build_object('version',image->'version','prompt',image->>'prompt','requestId',image->>'requestId','status',image->>'status') ||
          case when image ? 'jobId' then jsonb_build_object('jobId',image->>'jobId') else '{}'::jsonb end ||
          case when image->'cancellationRequested' = 'true' then jsonb_build_object('cancellationRequested',true) else '{}'::jsonb end;
        if m->'generatedImage'->>'mode' = 'edit' then
          image := image || jsonb_build_object('mode','edit');
          if m->'generatedImage'->>'sourceImageId' ~ '^[a-zA-Z0-9_-]{1,128}$' then
            image := image || jsonb_build_object('sourceImageId',m->'generatedImage'->>'sourceImageId');
          end if;
        end if;
        clean := clean || jsonb_build_object('generatedImage',image,'content','');
      end if;
      web := public.clean_web_search_metadata(m->'webSearch');
      if web is not null then clean := clean || jsonb_build_object('webSearch',web); end if;
      sources := '[]';
      if jsonb_typeof(m->'docsSources') = 'array' and jsonb_array_length(m->'docsSources') <= 3 then
        for source in select value from jsonb_array_elements(m->'docsSources') loop
          if source->>'url' ~ '^https://docs[.]runpod[.]io/(pods/storage/types|pods/troubleshooting/zero-gpus|serverless/endpoints/endpoint-configurations|serverless/endpoints/send-requests|storage/network-volumes)(#[a-z0-9][a-z0-9/-]{0,159})?$' and
            jsonb_typeof(source->'heading') = 'string' and char_length(source->>'heading') <= 160 and source->>'id' ~ '^[1-3]$' then
            sources := sources || jsonb_build_array(jsonb_build_object('id',(source->>'id')::integer,'heading',source->>'heading','url',source->>'url'));
          end if;
        end loop;
        clean := clean || jsonb_build_object('docsSources',sources);
      end if;
    else
      if jsonb_typeof(m->'imageName') = 'string' then clean := clean || jsonb_build_object('imageName',left(m->>'imageName',160)); end if;
      if m->'searchRequested' = 'true' then clean := clean || jsonb_build_object('searchRequested',true); end if;
      if m->'docsMode' = 'true' then clean := clean || jsonb_build_object('docsMode',true); end if;
    end if;
    messages := messages || jsonb_build_array(clean);
  end loop;
  clean := jsonb_build_object('title',p->>'title','messages',messages);
  clean := clean || jsonb_build_object('model',p->>'model');
  return clean;
end;
$$;
revoke all on function public.clean_chat_payload(jsonb) from public, anon, authenticated;

do $$
declare original_definition text;
begin
  if pg_catalog.to_regprocedure('public.save_chat_v3(uuid,jsonb,bigint,uuid,timestamptz)') is null then
    original_definition := pg_catalog.pg_get_functiondef('public.save_chat_v2(uuid,jsonb,bigint,uuid,timestamptz)'::regprocedure);
    if position('CREATE OR REPLACE FUNCTION public.save_chat_v2(' in original_definition) <> 1 or
      position('public.save_chat_v3(' in original_definition) > 0 then
      raise exception 'Cannot copy the history saver safely';
    end if;
    execute replace(original_definition, 'CREATE OR REPLACE FUNCTION public.save_chat_v2(', 'CREATE OR REPLACE FUNCTION public.save_chat_v3(');
  end if;
end;
$$;
revoke all on function public.save_chat_v3(uuid,jsonb,bigint,uuid,timestamptz) from public,anon;
grant execute on function public.save_chat_v3(uuid,jsonb,bigint,uuid,timestamptz) to authenticated;

create or replace function public.save_chat_v2(p_id uuid, p_payload jsonb, p_revision bigint, p_operation uuid, p_created_at timestamptz default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); existing public.chat_history;
begin
  if not public.chat_session_active() then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_id is null or p_operation is null or p_revision is null or p_revision<0 then raise exception 'Invalid save'; end if;
  insert into public.chat_history_accounts values(u) on conflict do nothing;
  perform 1 from public.chat_history_accounts where user_id=u for update;
  select * into existing from public.chat_history where user_id=u and id=p_id;
  if existing.id is not null and exists (select 1 from jsonb_array_elements(existing.payload->'messages') as item(value)
    where value->'generatedImage'->'version' = '3'::jsonb) then
    return jsonb_build_object('status','conflict','revision',existing.revision);
  end if;
  return public.save_chat_v3(p_id,p_payload,p_revision,p_operation,p_created_at);
end;
$$;
revoke all on function public.save_chat_v2(uuid,jsonb,bigint,uuid,timestamptz) from public,anon;
grant execute on function public.save_chat_v2(uuid,jsonb,bigint,uuid,timestamptz) to authenticated;

create or replace function public.get_chat_history_v3(p_id uuid, p_offset integer default 0, p_limit integer default 100) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.chat_session_active() then raise exception 'Authentication required' using errcode='42501'; end if;
  return (select jsonb_build_object('id',id,'payload',payload - 'messages' || jsonb_build_object('messages',
    coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(payload->'messages') with ordinality x(value,n)
      where n>greatest(0,p_offset) and n<=greatest(0,p_offset)+greatest(1,least(p_limit,100))),'[]')),
    'totalMessages',jsonb_array_length(payload->'messages'),'revision',revision,'updatedAt',extract(epoch from last_messaged_at)*1000)
    from public.chat_history where user_id=auth.uid() and id=p_id);
end;
$$;
revoke all on function public.get_chat_history_v3(uuid,integer,integer) from public,anon;
grant execute on function public.get_chat_history_v3(uuid,integer,integer) to authenticated;

create or replace function public.get_chat_history_v2(p_id uuid, p_offset integer default 0, p_limit integer default 100) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not public.chat_session_active() then raise exception 'Authentication required' using errcode='42501'; end if;
  if exists (select 1 from public.chat_history h, jsonb_array_elements(h.payload->'messages') as item(value)
    where h.user_id=auth.uid() and h.id=p_id and value->'generatedImage'->'version' = '3'::jsonb) then
    raise exception 'Reload Kiddo Chat to open pictures';
  end if;
  result := public.get_chat_history_v3(p_id,p_offset,p_limit);
  return result;
end;
$$;
revoke all on function public.get_chat_history_v2(uuid,integer,integer) from public,anon;
grant execute on function public.get_chat_history_v2(uuid,integer,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
