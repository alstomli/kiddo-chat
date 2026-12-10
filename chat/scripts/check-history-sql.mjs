import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const { PGlite } = await import(process.env.CHAT_TEST_PGLITE ? pathToFileURL(resolve(process.env.CHAT_TEST_PGLITE)).href : '@electric-sql/pglite');
import { readFile, readdir } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function fixture({ beforeHistory, until } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text, is_anonymous boolean default false,
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz);
    create table auth.sessions(id uuid primary key, user_id uuid references auth.users on delete cascade, not_after timestamptz);
    create table auth.identities(id uuid primary key, provider_id text, user_id uuid references auth.users on delete cascade,
      provider text, identity_data jsonb, email text generated always as (lower(identity_data->>'email')) stored);
    create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid(),auth.jwt() to authenticated, anon;
  `);
  const dir = `${root}/supabase/migrations`;
  for (const file of (await readdir(dir)).filter(file => file.endsWith('.sql') && (!until || file < until)).sort()) {
    if (file !== '202611080001_accounts.sql' && beforeHistory) { await beforeHistory(db); beforeHistory = undefined; }
    await db.exec(await readFile(`${dir}/${file}`, 'utf8'));
  }
  const addUser = async (id = randomUUID()) => {
    const session = randomUUID(); const email = `qa-${id}@example.com`;
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [id,email]);
    await db.query('insert into auth.sessions(id,user_id) values ($1,$2)', [session,id]);
    await db.query('insert into auth.identities(id,provider_id,user_id,provider,identity_data) values ($1,$2,$1,$3,$4)',
      [id, `google-${id}`, 'google', { sub: `google-${id}`, email, email_verified: true }]);
    return { id, session };
  };
  const as = async (user, role = 'authenticated') => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(user ? { sub: user.id, session_id: user.session } : {})]);
    await db.exec(`set role ${role}`);
  };
  const admin = () => db.exec('reset role');
  return { db, addUser, as, admin };
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const check = (name, test) => test().then(() => console.log(`PASS: ${name}`));
const taggedChat = model => (text = 'hello', title = 'Independent QA') => ({ title, model, messages: [
  { id: randomUUID(), role: 'user', content: text },
  { id: randomUUID(), role: 'assistant', content: 'A terminal answer', state: 'complete', model },
] });
const chat = taggedChat('4bit');
const bf16Chat = taggedChat('bf16');
const FOUR_BIT_ONLY = '202612010001_4bit_only_history.sql';
const rpc = async (db, sql, params = []) => (await db.query(`select public.${sql} as value`, params)).rows[0].value;
async function helpers(f) {
  const { db } = f;
  const names = (await db.query("select proargnames from pg_proc where proname='save_chat' and pronamespace='public'::regnamespace")).rows[0].proargnames;
  const save = (id, payload = chat(), revision = 0, op = randomUUID(), created = new Date().toISOString()) =>
    rpc(db, names.length >= 5 ? 'save_chat($1,$2,$3,$4,$5)' : 'save_chat($1,$2,$3,$4)',
      names.length >= 5 ? [id,payload,revision,op,created] : [id,payload,revision,op]);
  const get = id => rpc(db, 'get_chat_history($1)', [id]);
  const usage = () => rpc(db, 'chat_history_usage()');
  return { save, get, usage };
}

await check('account cap includes existing accounts, permits existing login, transactional rollback and deletion frees slot', async () => {
  const f = await fixture({ beforeHistory: async db => {
    for (let i=0;i<99;i++) await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [randomUUID(),`existing${i}@example.com`]);
  } });
  try {
    assert.equal(await rpc(f.db,'registration_capacity()').then(v=>v.available),true);
    const existingId=(await f.db.query('select id from auth.users limit 1')).rows[0].id;
    await f.db.query('insert into auth.users(id,email) values ($1,$2) on conflict(id) do nothing',[existingId,'ignored@example.com']);
    assert.equal((await f.db.query('select accounts from public.registration_slots')).rows[0].accounts,99);
    const user = await f.addUser();
    assert.equal(await rpc(f.db,'registration_capacity()').then(v=>v.available),false);
    await f.db.query('insert into auth.users(id,email) values ($1,$2) on conflict(id) do nothing',[existingId,'ignored-at-full@example.com']);
    assert.equal((await f.db.query('select accounts from public.registration_slots')).rows[0].accounts,100);
    await assert.rejects(f.addUser(), /Registration is full/);
    assert.equal((await f.db.query('select count(*)::int n from auth.users')).rows[0].n,100);
    await f.as(user);
    assert.equal(await rpc(f.db,'chat_session_active()'),true);
    await f.admin();
    const remove = (await f.db.query('select id from auth.users where id<>$1 limit 1',[user.id])).rows[0].id;
    await f.db.query('delete from auth.users where id=$1',[remove]);
    await f.db.exec('begin');
    await f.addUser();
    await f.db.exec('rollback');
    assert.equal(await rpc(f.db,'registration_capacity()').then(v=>v.available),true);
    const results = await Promise.allSettled(Array.from({length: 8}, () => f.db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())',[randomUUID(),'parallel@example.com'])));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await f.db.query('select count(*)::int n from auth.users')).rows[0].n,100);
    assert.equal((await f.db.query('select accounts from public.registration_slots')).rows[0].accounts,100);
  } finally { await f.db.close(); }
});

await check('cloud ownership, privilege boundary, Google live sessions, immutable canonical payload and safe idempotency', async () => {
  const f = await fixture();
  try {
    const alice = await f.addUser(), bob = await f.addUser();
    const { save, get, usage } = await helpers(f);
    const id = randomUUID(), op = randomUUID();
    await f.as(alice);
    const payload = chat('你好🌍');
    payload.image = 'data:image/png;base64,PRIVATE';
    payload.messages[0].imageName = 'photo.png'; payload.messages[0].image = 'SECRET_IMAGE';
    payload.messages[1].note = 'PRIVATE_RAW_ERROR'; payload.messages[1].diagnostics = { token: 'PRIVATE_TOKEN' };
    const first = await save(id,payload,0,op);
    assert.equal(first.status,'saved'); assert.equal(first.revision,1);
    const persisted = await get(id); const serialized = JSON.stringify(persisted);
    assert.ok(serialized.includes('你好🌍')); assert.ok(serialized.includes('photo.png'));
    for (const secret of ['PRIVATE','SECRET_IMAGE','PRIVATE_RAW_ERROR','PRIVATE_TOKEN']) assert.ok(!serialized.includes(secret),secret);
    assert.equal((await save(id,payload,0,op)).status,'saved');
    assert.equal((await save(id,chat('replace attack'),0,op)).status,'conflict');
    assert.equal((await get(id)).revision,1);
    assert.ok(JSON.stringify(await get(id)).includes('你好🌍'));
    assert.equal((await save(id,chat('stale'),0)).status,'conflict');
    assert.equal((await save(id,chat('updated'),1)).revision,2);
    await assert.rejects(f.db.query('insert into public.chat_history(user_id,id,payload,payload_bytes,last_operation) values($1,$2,$3,1,$4)',[alice.id,randomUUID(),{},randomUUID()]), /permission denied/);
    await assert.rejects(f.db.query('update public.chat_history set payload=$1', [{}]), /permission denied/);
    await assert.rejects(rpc(f.db,'measure_chat_storage()'), /permission denied/);
    await f.as(bob);
    assert.equal(await get(id),null); assert.equal((await usage()).count,0);
    assert.equal((await f.db.query('select id from public.chat_history')).rows.length,0);
    await rpc(f.db,'delete_chat($1)',[id]);
    await f.as(alice); assert.equal((await usage()).count,1);
    await f.admin(); await f.db.query('delete from auth.sessions where id=$1',[alice.session]);
    await f.as(alice);
    for (const sql of ['chat_history_usage()','list_chat_history()','get_chat_history($1)','delete_chat($1)']) {
      await assert.rejects(rpc(f.db,sql,sql.includes('$1')?[id]:[]), /Authentication required/);
    }
    assert.equal((await f.db.query('select id from public.chat_history')).rows.length,0);
    await f.as(null,'anon');
    await assert.rejects(rpc(f.db,'chat_history_usage()'), /permission denied/);
    await assert.rejects(f.db.query('select * from public.chat_history'), /permission denied/);
  } finally { await f.db.close(); }
});

await check('only 4bit chats can be saved: bf16, untagged and unknown models are rejected and useAdapter is not kept', async () => {
  const f = await fixture();
  try {
    const user = await f.addUser(); await f.as(user); const { save, get, usage } = await helpers(f);
    const id = randomUUID(), payload = chat(); payload.useAdapter = false; payload.messages[1].useAdapter = true;
    assert.equal((await save(id, payload)).status, 'saved');
    const stored = (await get(id)).payload;
    assert.equal(stored.model, '4bit'); assert.equal(stored.messages[1].model, '4bit');
    assert.equal(JSON.stringify(stored).includes('useAdapter'), false, 'useAdapter is no longer kept');
    const before = await usage();
    for (const model of ['bf16', 'awq', 'unknown', '4BIT', '', null, 4, {}, undefined]) {
      const conversation = chat(); if (model === undefined) delete conversation.model; else conversation.model = model;
      await assert.rejects(save(randomUUID(), conversation), /Unsupported conversation model/, `conversation tagged ${JSON.stringify(model)}`);
      const answer = chat(); if (model === undefined) delete answer.messages[1].model; else answer.messages[1].model = model;
      await assert.rejects(save(randomUUID(), answer), /Unsupported answer model/, `answer tagged ${JSON.stringify(model)}`);
    }
    await assert.rejects(save(randomUUID(), bf16Chat()), /Unsupported.*model/);
    assert.deepEqual(await usage(), before, 'Rejected models must not mutate cloud history or consume quota');
  } finally { await f.db.close(); }
});

await check('the 4-bit history migration is additive: earlier 4bit rows stay intact, load and save again', async () => {
  const migration = '202611190001_4bit_history.sql';
  const f = await fixture({ until: migration });
  try {
    const user = await f.addUser(); await f.as(user); const { save, get, usage } = await helpers(f);
    const bf16Id = randomUUID(); assert.equal((await save(bf16Id, bf16Chat('bf16 before'))).status, 'saved');
    await assert.rejects(save(randomUUID(), { ...bf16Chat(), model: '4bit' }), /Unsupported.*model/i, 'BF16-only cleaner precedes this migration');
    const awqId = randomUUID(), awq = chat('awq answer'); awq.model = '4bit'; awq.messages[1].model = '4bit';
    await f.admin();
    await f.db.query('insert into public.chat_history(user_id,id,payload,payload_bytes,last_operation) values ($1,$2,$3,$4,$5)',
      [user.id, awqId, awq, Buffer.byteLength(JSON.stringify(awq)), randomUUID()]);
    const rowsBefore = (await f.db.query('select user_id,id,payload,payload_bytes,revision,last_messaged_at from public.chat_history order by id')).rows;
    const sql = await readFile(`${root}/supabase/migrations/${migration}`, 'utf8');
    await f.db.exec(sql); await f.db.exec(sql);
    assert.deepEqual((await f.db.query('select user_id,id,payload,payload_bytes,revision,last_messaged_at from public.chat_history order by id')).rows, rowsBefore,
      'Applying (and reapplying) the migration must not change stored rows');
    await f.as(user);
    assert.equal((await get(awqId)).payload.model, '4bit'); assert.equal((await get(bf16Id)).payload.model, 'bf16');
    const before = await usage();
    awq.messages.push({ id: randomUUID(), role: 'user', content: 'follow-up' }, { id: randomUUID(), role: 'assistant', content: 'more', state: 'complete', model: '4bit' });
    assert.equal((await save(awqId, awq, 1)).status, 'saved');
    assert.equal((await get(awqId)).payload.messages[3].model, '4bit');
    assert.equal((await usage()).count, before.count);
    await assert.rejects(save(randomUUID(), { ...chat(), model: 'awq' }), /Unsupported.*model/i);
  } finally { await f.db.close(); }
});

await check('the 4-bit-only migration deletes bf16 and untagged rows with tombstones, keeps 4-bit rows, and frees their quota', async () => {
  const f = await fixture({ until: FOUR_BIT_ONLY });
  try {
    const alice = await f.addUser(), bob = await f.addUser(); const { save, get, usage } = await helpers(f);
    const untaggedChat = () => { const c = chat(); delete c.model; delete c.messages[1].model; return c; };
    const untaggedAnswer = () => { const c = chat(); c.messages.push({ id: randomUUID(), role: 'user', content: 'more' }, { id: randomUUID(), role: 'assistant', content: 'old', state: 'complete' }); return c; };
    const bf16Answer = () => { const c = chat(); c.messages[1].model = 'bf16'; c.messages[1].useAdapter = true; return c; };
    const generatedImage = () => { const c = chat('draw'); c.messages.push({ id: randomUUID(), role: 'assistant', content: '', state: 'complete',
      generatedImage: { version: 1, prompt: 'a fox', requestId: 'request-1', jobId: 'job-1', status: 'completed' } }); return c; };
    const retired = new Map(), kept = new Set();
    await f.as(alice);
    for (let i = 0; i < 44; i++) { const id = randomUUID(); assert.equal((await save(id, chat(`kept ${i}`))).status, 'saved'); kept.add(id); }
    const imageId = randomUUID(); assert.equal((await save(imageId, generatedImage())).status, 'saved'); kept.add(imageId);
    for (const [name, payload] of [['bf16 conversation', bf16Chat()], ['untagged conversation', untaggedChat()], ['untagged answer', untaggedAnswer()], ['bf16 answer', bf16Answer()]]) {
      const id = randomUUID(); assert.equal((await save(id, payload)).status, 'saved', name); retired.set(id, alice.id);
    }
    await f.admin();
    const awqId = randomUUID(), awq = { ...chat(), model: 'awq' };
    await f.db.query('insert into public.chat_history(user_id,id,payload,payload_bytes,last_operation) values ($1,$2,$3,$4,$5)',
      [alice.id, awqId, awq, Buffer.byteLength(JSON.stringify(awq)), randomUUID()]);
    retired.set(awqId, alice.id);
    await f.as(bob);
    const bobKept = randomUUID(); assert.equal((await save(bobKept, chat('bob 4bit'))).status, 'saved'); kept.add(bobKept);
    const bobRetired = randomUUID(); assert.equal((await save(bobRetired, bf16Chat('bob bf16'))).status, 'saved'); retired.set(bobRetired, bob.id);
    await f.as(alice);
    assert.equal((await usage()).count, 50, 'hidden rows fill the 50-conversation cap before the migration');
    await f.admin();
    const keptRows = async () => (await f.db.query('select user_id,id,payload,payload_bytes,revision,last_messaged_at,last_operation from public.chat_history where id=any($1::uuid[]) order by id', [[...kept]])).rows;
    const before = await keptRows();
    const tombstonesBefore = (await f.db.query('select count(*)::int n from public.chat_history_deleted')).rows[0].n;
    const sql = await readFile(`${root}/supabase/migrations/${FOUR_BIT_ONLY}`, 'utf8');
    await f.db.exec(sql); await f.db.exec(sql);
    assert.deepEqual(await keptRows(), before, '4-bit rows, including one holding a retired generated-image answer, are unchanged');
    assert.deepEqual((await f.db.query('select id from public.chat_history where id=any($1::uuid[])', [[...retired.keys()]])).rows, [], 'bf16 and untagged rows are gone');
    const tombstones = (await f.db.query('select user_id,id from public.chat_history_deleted')).rows;
    assert.equal(tombstones.length, tombstonesBefore + retired.size, 'one tombstone per deleted row, and reapplying adds none');
    for (const [id, owner] of retired) assert.ok(tombstones.some(row => row.id === id && row.user_id === owner), `tombstone for ${id}`);
    for (const owner of [alice, bob]) {
      const expected = (await f.db.query('select count(*)::int count, coalesce(sum(payload_bytes),0)::int bytes from public.chat_history where user_id=$1 and id=any($2::uuid[])', [owner.id, [...kept]])).rows[0];
      await f.as(owner);
      const after = await usage();
      assert.deepEqual([after.count, after.bytes], [expected.count, expected.bytes], 'usage counts only the remaining 4-bit rows');
      await f.admin();
    }
    await f.as(alice);
    assert.equal((await usage()).count, 45);
    for (let i = 0; i < 5; i++) assert.deepEqual((await save(randomUUID(), chat(`new ${i}`))).evicted, [], 'freed quota takes new chats without evicting 4-bit chats');
    for (const id of [...retired.keys()].filter(id => retired.get(id) === alice.id)) assert.equal((await save(id, chat('resurrect'), 0)).status, 'deleted', 'a tombstone stops an older browser re-creating the row');
    await assert.rejects(save(randomUUID(), bf16Chat()), /Unsupported conversation model/);
    await assert.rejects(save(randomUUID(), untaggedChat()), /Unsupported conversation model/);
    await assert.rejects(save(randomUUID(), untaggedAnswer()), /Unsupported answer model/);
    const fourBit = chat(); fourBit.useAdapter = false; fourBit.messages[1].useAdapter = false;
    const fourBitId = randomUUID();
    assert.equal((await save(fourBitId, fourBit)).status, 'saved');
    assert.equal(JSON.stringify((await get(fourBitId)).payload).includes('useAdapter'), false);
  } finally { await f.db.close(); }
});

for (const missing of ['202611110004_versioned_image_history_writes.sql', '202611190001_4bit_history.sql']) {
  await check(`the 4-bit-only migration refuses to run without ${missing} and changes nothing`, async () => {
    const f = await fixture({ until: missing });
    try {
      const user = await f.addUser(); await f.as(user); const { save, get } = await helpers(f);
      const id = randomUUID(); assert.equal((await save(id, bf16Chat('kept while refused'))).status, 'saved');
      await f.admin();
      const rows = async () => (await f.db.query('select id,payload,revision from public.chat_history order by id')).rows;
      const cleaner = async () => (await f.db.query("select pg_get_functiondef('public.clean_chat_payload(jsonb)'::regprocedure) d")).rows[0].d;
      const [rowsBefore, cleanerBefore] = [await rows(), await cleaner()];
      await assert.rejects(f.db.exec(await readFile(`${root}/supabase/migrations/${FOUR_BIT_ONLY}`, 'utf8')), new RegExp(missing.replace('.', '[.]')));
      await f.db.exec('rollback');
      assert.deepEqual(await rows(), rowsBefore); assert.equal(await cleaner(), cleanerBefore);
      assert.equal((await f.db.query('select count(*)::int n from public.chat_history_deleted')).rows[0].n, 0);
      await f.as(user); assert.equal((await get(id)).payload.model, 'bf16');
    } finally { await f.db.close(); }
  });
}

const PICTURE_HISTORY = '202612100001_picture_history.sql';
const pictureChat = (generatedImage = { version: 3, prompt: 'A paper-cut fox, jianzhi style', width: 832, height: 1216, seed: 4294967295, jobId: 'job-1' }) => {
  const c = chat('Draw a fox');
  c.messages[1] = { ...c.messages[1], content: 'Here is your fox.', generatedImage };
  return c;
};

await check('picture history keeps current picture metadata and the reply text, still accepts retired image metadata, and rejects bad pictures', async () => {
  const f = await fixture();
  try {
    const user = await f.addUser(); await f.as(user);
    const saveV3 = (id, payload, revision = 0) => rpc(f.db, 'save_chat_v3($1,$2,$3,$4,$5)', [id, payload, revision, randomUUID(), new Date().toISOString()]);
    const getV3 = id => rpc(f.db, 'get_chat_history_v3($1)', [id]);
    const id = randomUUID(), payload = pictureChat();
    payload.messages[1].generatedImage.image_base64 = 'PRIVATE_BYTES';
    payload.messages.push({ id: randomUUID(), role: 'assistant', content: '', state: 'complete', model: '4bit', generatedImage: { version: 1, prompt: 'a fox', requestId: 'request-1', jobId: 'job-1', status: 'completed' } });
    assert.equal((await saveV3(id, payload)).status, 'saved');
    const stored = (await getV3(id)).payload.messages;
    assert.deepEqual(stored[1].generatedImage, { version: 3, prompt: 'A paper-cut fox, jianzhi style', width: 832, height: 1216, seed: 4294967295, jobId: 'job-1' });
    assert.equal(stored[1].content, 'Here is your fox.');
    assert.equal(stored[2].generatedImage.version, 1, 'retired image metadata keeps its existing handling');
    const withoutSeed = pictureChat({ version: 3, prompt: 'A fox', width: 1024, height: 1024 });
    const seedless = randomUUID(); assert.equal((await saveV3(seedless, withoutSeed)).status, 'saved');
    assert.deepEqual((await getV3(seedless)).payload.messages[1].generatedImage, { version: 3, prompt: 'A fox', width: 1024, height: 1024 });
    const good = { version: 3, prompt: 'A fox', width: 1216, height: 832, seed: 0, jobId: 'job-2' };
    for (const bad of [{ width: 1000 }, { width: undefined }, { width: 832, height: 832 }, { width: '1216' }, { prompt: ' ' }, { prompt: ' A fox' }, { prompt: 'x'.repeat(2001) }, { prompt: 7 },
      { seed: -1 }, { seed: 4294967296 }, { seed: 1.5 }, { seed: '1' }, { seed: null }, { jobId: '-job' }, { jobId: 'a'.repeat(129) }, { jobId: 7 }]) {
      const picture = { ...good, ...bad }; for (const key of Object.keys(picture)) if (picture[key] === undefined) delete picture[key];
      await assert.rejects(saveV3(randomUUID(), pictureChat(picture)), /Invalid image metadata/, JSON.stringify(bad));
    }
  } finally { await f.db.close(); }
});

await check('older clients get a reload error or a conflict for a chat holding a picture, never a silent erase', async () => {
  const f = await fixture();
  try {
    const user = await f.addUser(); await f.as(user); const { save, get } = await helpers(f);
    const id = randomUUID();
    assert.equal((await rpc(f.db, 'save_chat_v3($1,$2,$3,$4,$5)', [id, pictureChat(), 0, randomUUID(), new Date().toISOString()])).status, 'saved');
    const before = await rpc(f.db, 'get_chat_history_v3($1)', [id]);
    await assert.rejects(rpc(f.db, 'get_chat_history_v2($1,$2,$3)', [id, 2, 100]), /Reload Kiddo Chat to open pictures/, 'even a page without the picture');
    await assert.rejects(get(id), /Reload Kiddo Chat to open pictures/);
    assert.deepEqual(await rpc(f.db, 'save_chat_v2($1,$2,$3,$4,$5)', [id, chat('erased'), 1, randomUUID(), new Date().toISOString()]), { status: 'conflict', revision: 1 });
    assert.equal((await save(id, chat('erased'), 1)).status, 'conflict');
    assert.deepEqual(await rpc(f.db, 'get_chat_history_v3($1)', [id]), before);
    const plain = randomUUID();
    assert.equal((await rpc(f.db, 'save_chat_v2($1,$2,$3,$4,$5)', [plain, chat('plain'), 0, randomUUID(), new Date().toISOString()])).status, 'saved', 'older clients keep working on chats without pictures');
    assert.equal((await rpc(f.db, 'get_chat_history_v2($1)', [plain])).revision, 1);
    assert.equal((await save(plain, chat('plain again'), 1)).status, 'saved');
    await f.admin();
    const sql = await readFile(`${root}/supabase/migrations/${PICTURE_HISTORY}`, 'utf8');
    await f.db.exec(sql);
    await f.as(user);
    assert.equal((await rpc(f.db, 'save_chat_v3($1,$2,$3,$4,$5)', [id, pictureChat(), 1, randomUUID(), new Date().toISOString()])).status, 'saved', 'reapplying the migration keeps save_chat_v3 a plain saver');
  } finally { await f.db.close(); }
});

await check('picture history refuses to run before the 4-bit-only history migration and changes nothing', async () => {
  const f = await fixture({ until: FOUR_BIT_ONLY });
  try {
    const cleaner = async () => (await f.db.query("select pg_get_functiondef('public.clean_chat_payload(jsonb)'::regprocedure) d")).rows[0].d;
    const before = await cleaner();
    await assert.rejects(f.db.exec(await readFile(`${root}/supabase/migrations/${PICTURE_HISTORY}`, 'utf8')), /202612010001_4bit_only_history[.]sql/);
    await f.db.exec('rollback');
    assert.equal(await cleaner(), before);
    assert.equal((await f.db.query("select to_regprocedure('public.save_chat_v3(uuid,jsonb,bigint,uuid,timestamptz)') p")).rows[0].p, null);
  } finally { await f.db.close(); }
});

await check('atomic chat count cap, LRU eviction, protected current chat, pagination, stale deletion and rollback', async () => {
  const f = await fixture();
  try {
    const user = await f.addUser(); await f.as(user);
    const { save, get, usage } = await helpers(f); const ids=[];
    for(let i=0;i<50;i++) { const id=randomUUID(); ids.push(id); assert.equal((await save(id,chat(`message${i}`))).status,'saved'); }
    assert.equal((await usage()).count,50);
    assert.equal((await save(ids[0],chat('oldest is now current'),1)).status,'saved');
    const newId=randomUUID(); const result=await save(newId,chat('newest'));
    assert.equal(result.status,'saved'); assert.deepEqual(result.evicted,[ids[1]]);
    assert.equal(await get(ids[1]),null); assert.ok(await get(ids[0]));
    assert.equal((await save(ids[1],chat('stale offline retry'))).status,'deleted');
    const first=await rpc(f.db,'list_chat_history(null,null,20)');
    assert.equal(first.length,20); assert.equal('messages' in first[0],false);
    const second=await rpc(f.db,'list_chat_history($1,$2,20)',[first.at(-1).cursor,first.at(-1).id]);
    assert.equal(second.length,20); assert.equal(new Set([...first,...second].map(c=>c.id)).size,40);
    await f.db.exec('begin');
    const transient=randomUUID(); const before=await usage();
    assert.equal((await save(transient)).status,'saved');
    await f.db.exec('rollback');
    assert.equal(await get(transient),null); assert.deepEqual(await usage(),before);
    const deleted=ids[0]; await rpc(f.db,'delete_chat($1)',[deleted]);
    assert.equal((await usage()).count,49);
    assert.equal((await save(deleted,chat('delayed in-flight response'),2)).status,'deleted');
    assert.equal(await get(deleted),null);
  } finally { await f.db.close(); }
});

await check('UTF-8 budget includes canonical metadata; whole-chat byte eviction; oversized writes preserve current state', async () => {
  const f = await fixture();
  try {
    const user=await f.addUser(); await f.as(user); const {save,get,usage}=await helpers(f);
    const old=randomUUID(), current=randomUUID();
    await save(old,chat('中'.repeat(300000)));
    await save(current,chat('🌍'.repeat(300000)));
    assert.equal(await get(old),null); assert.equal((await usage()).count,1);
    await f.admin();
    const row=(await f.db.query('select payload_bytes,octet_length(convert_to(payload::text,\'UTF8\')) as actual from public.chat_history where id=$1',[current])).rows[0];
    assert.equal(row.payload_bytes,row.actual); assert.ok(row.actual>1200000);
    await f.as(user); const before=await get(current), beforeUsage=await usage();
    assert.equal((await save(current,chat('🌍'.repeat(500000)),1)).status,'oversized');
    assert.deepEqual(await get(current),before); assert.deepEqual(await usage(),beforeUsage);
    for (const payload of [null,{}, {title:'bad',model:'4bit',messages:null}, {title:'bad',model:'4bit',messages:[{}]}, {title:'bad',model:'4bit',messages:[{id:'m',role:'assistant',content:'not terminal',model:'4bit'}]}]) {
      await assert.rejects(save(randomUUID(),payload), /Invalid|terminal/);
    }
    assert.deepEqual(await usage(),beforeUsage);
    const exactId=randomUUID(), exactPayload=chat('');
    await f.admin();
    const overhead=(await f.db.query("select octet_length(convert_to((public.clean_chat_payload($1)||jsonb_build_object('id',$2::uuid))::text,'UTF8')) n",[exactPayload,exactId])).rows[0].n;
    exactPayload.messages[0].content='x'.repeat(2000000-overhead);
    await f.as(user);
    assert.equal((await save(exactId,exactPayload)).status,'saved');
    assert.equal((await usage()).bytes,2000000);
    exactPayload.messages[0].content+='x';
    assert.equal((await save(exactId,exactPayload,1)).status,'oversized');
    assert.equal((await usage()).bytes,2000000);
  } finally { await f.db.close(); }
});

await check('bounded tombstones prevent delete-before-create resurrection, expired retries cannot resurrect, message pages stay bounded', async () => {
  const f=await fixture();
  try {
    const user=await f.addUser(); await f.as(user); const {save,get}=await helpers(f);
    const absent=randomUUID(); await rpc(f.db,'delete_chat($1)',[absent]); await rpc(f.db,'delete_chat($1)',[absent]);
    assert.equal((await save(absent)).status,'deleted','A create delayed until after deletion must not resurrect');
    await f.admin();
    assert.equal((await f.db.query('select count(*)::int n from public.chat_history_deleted')).rows[0].n,1,'Repeated delete is idempotent');
    await f.as(user);
    const existing=randomUUID(); const payload={title:'Paged',model:'4bit',messages:Array.from({length:235},(_,i)=>({id:`m${i}`,role:'user',content:`text${i}`}))};
    await save(existing,payload);
    const a=await get(existing), b=await rpc(f.db,'get_chat_history($1,100,1000)',[existing]);
    assert.equal(a.totalMessages,235); assert.equal(a.payload.messages.length,100);
    assert.equal(b.payload.messages.length,100); assert.equal(b.payload.messages[0].id,'m100');
    const old=randomUUID(); await save(old); await rpc(f.db,'delete_chat($1)',[old]);
    await f.admin();
    await f.db.query("update public.chat_history_deleted set deleted_at=now()-interval '49 hours' where id=$1",[old]);
    await rpc(f.db,'measure_chat_storage()');
    assert.equal((await f.db.query('select count(*)::int n from public.chat_history_deleted where id=$1',[old])).rows[0].n,0);
    await f.as(user);
    assert.equal((await save(old,chat('stale create'),0,randomUUID(),new Date(Date.now()-49*3600000).toISOString())).status,'expired');
    assert.equal((await save(old,chat('stale update'),1)).status,'deleted');
    await f.admin();
    await f.db.exec('delete from public.chat_history_deleted');
    await f.db.query("insert into public.chat_history_deleted(user_id,id) select $1,md5('qa'||n)::uuid from generate_series(1,1000) n",[user.id]);
    await f.as(user);
    assert.equal((await save(randomUUID())).status,'create_limited');
    await assert.rejects(rpc(f.db,'delete_chat($1)',[randomUUID()]),/Recent deletion limit reached/);
    await f.admin(); const marker=(await f.db.query('select id from public.chat_history_deleted limit 1')).rows[0].id; await f.as(user);
    await rpc(f.db,'delete_chat($1)',[marker]);
    assert.equal((await save(existing,chat('existing still updates'),1)).status,'saved');
    await rpc(f.db,'delete_chat($1)',[existing]);
    await f.admin();
    assert.ok((await f.db.query('select count(*)::int n from public.chat_history_deleted')).rows[0].n<=1050);
  } finally { await f.db.close(); }
});

await check('database guard warns350MB, blocks400MB, resumes onlybelow350MB; paused saves cannot evict; service role only', async () => {
  const f=await fixture();
  try {
    const user=await f.addUser(); const {save,usage}=await helpers(f); await f.as(user);
    const id=randomUUID(); await save(id); const before=await usage(); await f.admin();
    await f.db.exec('create table public.qa_size(bytes bigint); insert into public.qa_size values(0); create function public.qa_database_bytes() returns bigint language sql as $$select bytes from public.qa_size$$;');
    const original=(await f.db.query("select pg_get_functiondef('public.measure_chat_storage()'::regprocedure) as definition")).rows[0].definition;
    assert.ok(original.includes('pg_catalog.pg_database_size(pg_catalog.current_database())'));
    await f.db.exec(original.replace('pg_catalog.pg_database_size(pg_catalog.current_database())','public.qa_database_bytes()'));
    for(const [size,warning,paused] of [[349999999,false,false],[350000000,true,false],[399999999,true,false],[400000000,true,true],[399999999,true,true],[350000000,true,true],[349999999,false,false]]) {
      await f.db.query('update public.qa_size set bytes=$1',[size]);
      await f.db.exec('set role service_role'); const result=await rpc(f.db,'measure_chat_storage()'); await f.admin();
      assert.equal(result.warning,warning,`${size} warning`); assert.equal(result.paused,paused,`${size} paused`);
    }
    await f.db.exec('update public.qa_size set bytes=400000000'); await f.as(user);
    assert.equal((await save(randomUUID())).status,'paused');
    assert.equal((await usage()).count,before.count); assert.equal((await usage()).bytes,before.bytes);
    await assert.rejects(rpc(f.db,'measure_chat_storage()'),/permission denied/);
  } finally { await f.db.close(); }
});

await check('web citation metadata is bounded, whitelisted and private; legacy source metadata survives', async () => {
  const f = await fixture();
  try {
    const user = await f.addUser(); await f.as(user);
    const { save, get } = await helpers(f);
    const source = { runId: 'run1', sourceId: 'S1', title: 'A source', url: 'https://example.com/docs', retrievedAt: '2026-11-10T13:00:00Z', evidenceKind: 'page' };
    const metadata = { version: 1, runId: 'run1', outcome: 'completed', sources: [source] };
    const payload = chat(); payload.messages[0].searchRequested = true;
    payload.messages[1].webSearch = { ...metadata, providerKey: 'key-sentinel', sources: [{ ...source, body: 'raw-page-sentinel' }] };
    payload.messages[1].docsSources = [{ id: 1, heading: 'Idle timeout', url: 'https://docs.runpod.io/serverless/endpoints/endpoint-configurations#idle-timeout' }];
    const id = randomUUID(); assert.equal((await save(id, payload)).status, 'saved');
    const stored = (await get(id)).payload;
    assert.equal(stored.messages[0].searchRequested, true);
    assert.deepEqual(stored.messages[1].webSearch, metadata);
    assert.deepEqual(stored.messages[1].docsSources, payload.messages[1].docsSources);
    assert.doesNotMatch(JSON.stringify(stored), /raw-page-sentinel|key-sentinel/);
    await assert.rejects(rpc(f.db, 'clean_web_search_metadata($1)', [metadata]), /permission denied/);
    for (const bad of [{ url: 'javascript:alert(1)' }, { url: 'https://user:pass@example.com/' }, { runId: 'stale' }, { sourceId: 'S0' }, { retrievedAt: '2026-99-99T13:00:00Z' }]) {
      const invalid = chat(); invalid.messages[1].webSearch = { ...metadata, sources: [{ ...source, ...bad }] };
      const invalidId = randomUUID(); assert.equal((await save(invalidId, invalid)).status, 'saved');
      assert.equal((await get(invalidId)).payload.messages[1].webSearch, undefined);
    }
  } finally { await f.db.close(); }
});

console.log('Independent QA executed production migrations in PGlite PostgreSQL, with a simulated Supabase auth schema; no hosted changes. Parallel submissions share one serialized PGlite connection, so independent-session locking remains unverified.');
