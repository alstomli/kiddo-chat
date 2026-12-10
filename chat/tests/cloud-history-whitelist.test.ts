import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cloudPayload } from '../src/lib/cloud-history';
import { MODEL } from '../src/lib/models';
import { GENERATED_IMAGE_VERSION } from '../src/lib/generated-image';
import { IMAGE_SIZES, MAX_IMAGE_PROMPT_LENGTH, MAX_IMAGE_SEED, jobIdPattern } from '../src/lib/image-generation';

const MIGRATIONS = join(import.meta.dirname, '..', 'supabase', 'migrations');
function latestFunctionBody(name: string) {
  const definition = `function public.${name}(p jsonb)`;
  const files = readdirSync(MIGRATIONS).filter(file => file.endsWith('.sql')).sort().reverse();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/\r\n/g, '\n');
    const start = sql.lastIndexOf(definition);
    if (start === -1) continue;
    const bodyStart = sql.indexOf('$$', start) + 2;
    return sql.slice(bodyStart, sql.indexOf('$$', bodyStart));
  }
  throw new Error(`No migration defines public.${name}`);
}

function between(text: string, from: string, to: string) {
  const start = text.indexOf(from);
  assert.notEqual(start, -1, `SQL cleaner no longer contains "${from}"`);
  const end = text.indexOf(to, start + from.length);
  assert.notEqual(end, -1, `SQL cleaner no longer contains "${to}" after "${from}"`);
  return text.slice(start + from.length, end);
}

const builtKeys = (sql: string) => new Set([...sql.matchAll(/clean := (?:clean \|\| )?jsonb_build_object\('(\w+)'/g)].map(match => match[1]));
const firstObjectKeys = (sql: string) => new Set([...sql.matchAll(/'(\w+)',(?:m|p)->>'\w+'/g)].map(match => match[1]));
const sorted = (keys: Iterable<string>) => [...keys].sort();
function assertAccepted(clientKeys: Iterable<string>, sqlKeys: Iterable<string>) {
  const accepted = new Set(sqlKeys);
  assert.deepEqual(sorted(clientKeys).filter(key => !accepted.has(key)), [], 'the SQL cleaner drops fields the client sends (it may accept fields no client sends, such as retired generated-image metadata)');
}

const body = latestFunctionBody('clean_chat_payload');
const webBody = latestFunctionBody('clean_web_search_metadata');
const keysMatching = (sql: string, pattern: RegExp) => new Set([...sql.matchAll(pattern)].map(match => match[1]));
const assistantSql = between(body, "if m->>'role' = 'assistant' then", '\n    else\n');
const userSql = between(body, '\n    else\n', 'messages := messages ||');
const messageBaseSql = between(body, 'for m in select value', "if m->>'role' = 'assistant' then");
const conversationSql = body.slice(body.lastIndexOf('end loop;'));

const sample = cloudPayload({
  id: 'chat', title: 'title', updatedAt: 1, model: '4bit',
  messages: [{ id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', content: 'answer', state: 'error' }],
});
const [userMessage, assistantMessage] = sample.messages;
const baseKeys = ['content', 'id', 'role'];

test('cloud payload conversation fields are accepted by the SQL cleaner whitelist', () => {
  const listKeys = [...conversationSql.matchAll(/'(\w+)',messages\)/g)].map(match => match[1]);
  assertAccepted(Object.keys(sample), [...builtKeys(conversationSql), ...listKeys]);
});

test('cloud payload user message fields are accepted by the SQL cleaner whitelist', () => {
  assert.deepEqual(sorted(firstObjectKeys(messageBaseSql)), baseKeys, 'SQL keeps id, role and content on every message');
  assertAccepted(Object.keys(userMessage), [...baseKeys, ...builtKeys(userSql)]);
});

test('cloud payload assistant message fields are accepted by the SQL cleaner whitelist', () => {
  assertAccepted(Object.keys(assistantMessage), [...baseKeys, ...builtKeys(assistantSql)]);
});

test('cloud payload fixed reply notes match the SQL cleaner notes', () => {
  const sqlNotes = [...assistantSql.matchAll(/m->>'state' = '(\w+)' then clean := clean \|\| jsonb_build_object\('note','([^']*)'\)/g)]
    .map(([, state, note]) => [state, note]);
  const tsNotes = (['error', 'stopped', 'complete'] as const).map(state => [state, cloudPayload({
    id: 'chat', title: 'title', updatedAt: 1, model: '4bit', messages: [{ id: 'a', role: 'assistant', content: 'answer', state }],
  }).messages[0].note]).filter(([, note]) => note !== undefined);
  assert.deepEqual(tsNotes, sqlNotes);
});

test('cloud payload model IDs match the SQL cleaner model IDs', () => {
  const sqlModels = [...body.matchAll(/->>'model','?'?\) not in \(([^)]*)\)/g)].map(match => sorted(match[1].split(',').map(id => id.trim().replace(/'/g, ''))));
  assert.ok(sqlModels.length > 0, 'SQL cleaner no longer lists accepted model IDs');
  for (const models of sqlModels) assert.deepEqual(models, sorted([MODEL.id]));
});

const nestedMessage = cloudPayload({
  id: 'chat', title: 'title', updatedAt: 1, model: '4bit',
  messages: [{
    id: 'a', role: 'assistant', content: '', state: 'complete',
    docsSources: [{ id: 1, heading: 'Heading', url: 'https://docs.runpod.io/storage/network-volumes' }],
    webSearch: {
      version: 1, runId: 'run-1', outcome: 'completed',
      sources: [{ runId: 'run-1', sourceId: 'S1', title: 'Title', url: 'https://example.com/page', retrievedAt: '2026-01-01T00:00:00Z', evidenceKind: 'page' }],
    },
  }],
}).messages[0];

test('cloud payload docs source fields are accepted by the SQL cleaner whitelist', () => {
  const sourceSql = between(body, 'for source in select value from jsonb_array_elements(m->', 'end loop;');
  const sqlKeys = keysMatching(sourceSql, /'(\w+)',\(?source->/g);
  assert.ok(nestedMessage.docsSources?.[0], 'sample keeps its docs source');
  assertAccepted(Object.keys(nestedMessage.docsSources[0]), sqlKeys);
});

test('cloud payload web search fields are accepted by the SQL web metadata whitelist', () => {
  const sourceSql = between(webBody, 'for source in select value', 'end loop;');
  const resultSql = webBody.slice(webBody.lastIndexOf('return jsonb_build_object('));
  const metadata = nestedMessage.webSearch;
  assert.ok(metadata?.sources[0], 'sample keeps its web search metadata');
  assertAccepted(Object.keys(metadata), keysMatching(resultSql, /'(\w+)',(?:1|run|p->>|sources)/g));
  assertAccepted(Object.keys(metadata.sources[0]), keysMatching(sourceSql, /'(\w+)',(?:run|source->>)/g));
});

const pictureMessage = cloudPayload({
  id: 'chat', title: 'title', updatedAt: 1, model: '4bit',
  messages: [{ id: 'a', role: 'assistant', content: 'Here is your fox.', state: 'complete', model: '4bit',
    generatedImage: { version: GENERATED_IMAGE_VERSION, prompt: 'A paper-cut fox', width: 1024, height: 1024, seed: 42, jobId: 'job-1' } }],
}).messages[0];
const currentImageSql = between(assistantSql, `image->'version' = '${GENERATED_IMAGE_VERSION}'::jsonb then`, '\n      elsif ');

test('cloud payload picture metadata of the current version is accepted by the SQL cleaner whitelist, and the reply text is kept', () => {
  assert.ok(pictureMessage.generatedImage, 'sample keeps its picture metadata');
  assertAccepted(Object.keys(pictureMessage), [...baseKeys, ...builtKeys(assistantSql)]);
  const sqlKeys = keysMatching(currentImageSql, /'(\w+)',(?:image->|\d)/g);
  assert.deepEqual(sorted(sqlKeys), sorted(Object.keys(pictureMessage.generatedImage)), 'SQL keeps exactly the picture fields the client sends');
  assert.doesNotMatch(currentImageSql, /'content',''/, 'a picture reply keeps its short line of text');
});

test('the SQL cleaner checks picture sizes, seeds and job IDs by the same rules as the client', () => {
  const sizes = [...currentImageSql.matchAll(/'\[(\d+),(\d+)\]'::jsonb/g)].map(([, width, height]) => `${width}x${height}`);
  assert.deepEqual(sorted(sizes), sorted(IMAGE_SIZES.map(size => `${size.width}x${size.height}`)));
  assert.ok(currentImageSql.includes(`> ${MAX_IMAGE_SEED}`), 'SQL bounds the seed at the image model maximum');
  assert.ok(currentImageSql.includes(`'${jobIdPattern.source}'`), 'SQL checks job IDs with the client pattern');
  assert.ok(currentImageSql.includes(`> ${MAX_IMAGE_PROMPT_LENGTH}`), 'SQL bounds the image prompt as the client does');
});

function latestMigrationDefining(signature: string) {
  const files = readdirSync(MIGRATIONS).filter(file => file.endsWith('.sql')).sort().reverse();
  return files.find(file => readFileSync(join(MIGRATIONS, file), 'utf8').includes(signature));
}

test('the history RPCs the client calls are defined, and the RPCs older clients call refuse rows holding pictures', () => {
  const file = latestMigrationDefining('function public.get_chat_history_v3(');
  assert.ok(file, 'a migration defines get_chat_history_v3');
  const sql = readFileSync(join(MIGRATIONS, file), 'utf8');
  assert.ok(sql.includes("'CREATE OR REPLACE FUNCTION public.save_chat_v3('"), 'the same migration creates save_chat_v3');
  const olderReader = between(sql, 'function public.get_chat_history_v2(', '$$;');
  const olderWriter = between(sql, 'function public.save_chat_v2(', '$$;');
  for (const older of [olderReader, olderWriter]) assert.ok(older.includes(`value->'generatedImage'->'version' = '${GENERATED_IMAGE_VERSION}'::jsonb`), 'an older client never erases or misreads a picture');
  assert.match(olderWriter, /'status','conflict'/);
});
