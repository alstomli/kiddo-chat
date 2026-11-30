import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cloudPayload } from '../src/lib/cloud-history';
import { MODELS } from '../src/lib/models';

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

const body = latestFunctionBody('clean_chat_payload');
const webBody = latestFunctionBody('clean_web_search_metadata');
const keysMatching = (sql: string, pattern: RegExp) => new Set([...sql.matchAll(pattern)].map(match => match[1]));
const assistantSql = between(body, "if m->>'role' = 'assistant' then", '\n    else\n');
const userSql = between(body, '\n    else\n', 'messages := messages ||');
const messageBaseSql = between(body, 'for m in select value', "if m->>'role' = 'assistant' then");
const conversationSql = body.slice(body.lastIndexOf('end loop;'));

const sample = cloudPayload({
  id: 'chat', title: 'title', updatedAt: 1, model: 'bf16', useAdapter: false,
  messages: [{ id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', content: 'answer', state: 'error' }],
});
const [userMessage, assistantMessage] = sample.messages;
const baseKeys = ['content', 'id', 'role'];

test('cloud payload conversation fields match the SQL cleaner whitelist', () => {
  const listKeys = [...conversationSql.matchAll(/'(\w+)',messages\)/g)].map(match => match[1]);
  assert.deepEqual(sorted(Object.keys(sample)), sorted([...builtKeys(conversationSql), ...listKeys]));
});

test('cloud payload user message fields match the SQL cleaner whitelist', () => {
  assert.deepEqual(sorted(firstObjectKeys(messageBaseSql)), baseKeys, 'SQL keeps id, role and content on every message');
  assert.deepEqual(sorted(Object.keys(userMessage)), sorted([...baseKeys, ...builtKeys(userSql)]));
});

test('cloud payload assistant message fields match the SQL cleaner whitelist', () => {
  assert.deepEqual(sorted(Object.keys(assistantMessage)), sorted([...baseKeys, ...builtKeys(assistantSql)]));
});

test('cloud payload fixed reply notes match the SQL cleaner notes', () => {
  const sqlNotes = [...assistantSql.matchAll(/m->>'state' = '(\w+)' then clean := clean \|\| jsonb_build_object\('note','([^']*)'\)/g)]
    .map(([, state, note]) => [state, note]);
  const tsNotes = (['error', 'stopped', 'complete'] as const).map(state => [state, cloudPayload({
    id: 'chat', title: 'title', updatedAt: 1, messages: [{ id: 'a', role: 'assistant', content: 'answer', state }],
  }).messages[0].note]).filter(([, note]) => note !== undefined);
  assert.deepEqual(tsNotes, sqlNotes);
});

test('cloud payload model IDs match the SQL cleaner model IDs', () => {
  const sqlModels = [...body.matchAll(/->>'model','?'?\) not in \(([^)]*)\)/g)].map(match => sorted(match[1].split(',').map(id => id.trim().replace(/'/g, ''))));
  assert.ok(sqlModels.length > 0, 'SQL cleaner no longer lists accepted model IDs');
  for (const models of sqlModels) assert.deepEqual(models, sorted(MODELS.map(model => model.id)));
});

const nestedMessage = cloudPayload({
  id: 'chat', title: 'title', updatedAt: 1,
  messages: [{
    id: 'a', role: 'assistant', content: '', state: 'complete',
    generatedImage: { version: 2, mode: 'edit', sourceImageId: 'source-1', prompt: 'draw', requestId: 'request-1', jobId: 'job-1', status: 'completed', cancellationRequested: true },
    docsSources: [{ id: 1, heading: 'Heading', url: 'https://docs.runpod.io/storage/network-volumes' }],
    webSearch: {
      version: 1, runId: 'run-1', outcome: 'completed',
      sources: [{ runId: 'run-1', sourceId: 'S1', title: 'Title', url: 'https://example.com/page', retrievedAt: '2026-01-01T00:00:00Z', evidenceKind: 'page' }],
    },
  }],
}).messages[0];

test('cloud payload generated image fields match the SQL cleaner whitelist', () => {
  const imageSql = between(body, "image := jsonb_build_object('version'", "clean := clean || jsonb_build_object('generatedImage'");
  const sqlKeys = keysMatching(`jsonb_build_object('version'${imageSql}`, /'(\w+)',(?:image->|m->'generatedImage'|true|'edit')/g);
  assert.ok(nestedMessage.generatedImage, 'sample keeps its generated image');
  assert.deepEqual(sorted(Object.keys(nestedMessage.generatedImage)), sorted(sqlKeys));
});

test('cloud payload docs source fields match the SQL cleaner whitelist', () => {
  const sourceSql = between(body, 'for source in select value from jsonb_array_elements(m->', 'end loop;');
  const sqlKeys = keysMatching(sourceSql, /'(\w+)',\(?source->/g);
  assert.ok(nestedMessage.docsSources?.[0], 'sample keeps its docs source');
  assert.deepEqual(sorted(Object.keys(nestedMessage.docsSources[0])), sorted(sqlKeys));
});

test('cloud payload web search fields match the SQL web metadata whitelist', () => {
  const sourceSql = between(webBody, 'for source in select value', 'end loop;');
  const resultSql = webBody.slice(webBody.lastIndexOf('return jsonb_build_object('));
  const metadata = nestedMessage.webSearch;
  assert.ok(metadata?.sources[0], 'sample keeps its web search metadata');
  assert.deepEqual(sorted(Object.keys(metadata)), sorted(keysMatching(resultSql, /'(\w+)',(?:1|run|p->>|sources)/g)));
  assert.deepEqual(sorted(Object.keys(metadata.sources[0])), sorted(keysMatching(sourceSql, /'(\w+)',(?:run|source->>)/g)));
});
