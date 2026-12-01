begin;
do $$
begin
  if pg_catalog.to_regclass('public.chat_history') is null or pg_catalog.to_regclass('public.chat_history_deleted') is null or pg_catalog.to_regclass('public.chat_history_accounts') is null then
    raise exception '4-bit-only history requires the cloud history tables. Apply migration 202611080002_cloud_history.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.clean_web_search_metadata(jsonb)') is null then
    raise exception '4-bit-only history requires public.clean_web_search_metadata(jsonb). Apply migration 202611100001_web_search_metadata.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.save_chat_v2(uuid,jsonb,bigint,uuid,timestamptz)') is null then
    raise exception '4-bit-only history requires public.save_chat_v2. Apply migration 202611110004_versioned_image_history_writes.sql before this migration.';
  end if;
  if pg_catalog.to_regprocedure('public.clean_chat_payload(jsonb)') is null or
    position('''4bit''' in pg_catalog.pg_get_functiondef('public.clean_chat_payload(jsonb)'::regprocedure)) = 0 then
    raise exception '4-bit-only history requires the 4-bit history cleaner. Apply migration 202611190001_4bit_history.sql before this migration.';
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
      if image is not null and image <> 'null'::jsonb then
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

with retired as (
  select h.user_id, h.id from public.chat_history h
  where coalesce(h.payload->>'model','') <> '4bit'
    or jsonb_typeof(h.payload->'messages') is distinct from 'array'
    or exists (
      select 1 from jsonb_array_elements(case when jsonb_typeof(h.payload->'messages') = 'array' then h.payload->'messages' else '[]'::jsonb end) answer
      where answer->>'role' = 'assistant'
        and (answer->'generatedImage' is null or answer->'generatedImage' = 'null'::jsonb)
        and coalesce(answer->>'model','') <> '4bit')
), tombstones as (
  insert into public.chat_history_deleted(user_id,id) select user_id,id from retired on conflict do nothing
)
delete from public.chat_history h using retired r where h.user_id = r.user_id and h.id = r.id;

commit;
