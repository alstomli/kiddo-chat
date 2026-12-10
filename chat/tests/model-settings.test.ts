import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelSettingsPanel } from "../src/components/model-settings-panel";
import { initialConnection, statusRequests, updateConnection, type Connection } from "../src/lib/model-status";
import { DEFAULT_SETTINGS, SETTINGS_MAX, parseModelSettings, storedModelSettings, type ChatSettings } from "../src/lib/chat-settings";

function renderPanel(connection = initialConnection(), preferences: ChatSettings = { ...DEFAULT_SETTINGS }, options: Partial<Parameters<typeof ModelSettingsPanel>[0]> = {}) {
  return renderToStaticMarkup(createElement(ModelSettingsPanel, {
    canUseAdvancedSettings: true, connection, preferences, busy: false, temperature: 0.7, onTemperatureChange() {},
    diagnosticsEnabled: false, onDiagnosticsChange() {}, onApply() {}, onRefresh() {}, ...options,
  }));
}
const live = (extra: Partial<Connection> = {}) => updateConnection(initialConnection(), { mode: "live", ready: true, limits: SETTINGS_MAX, ...extra });

test("normal accounts see the connection and creativity without advanced controls even with stale capability flags", () => {
  const html = renderPanel(live({ diagnosticsAvailable: true }), undefined, { canUseAdvancedSettings: false, diagnosticsEnabled: true });
  assert.match(html, /Model connection/); assert.match(html, /Qwen3\.8-27B-4bit connection/); assert.match(html, /Creativity/);
  assert.doesNotMatch(html, /<details|Advanced settings|Reuse cached prefixes|Request diagnostics|Apply settings|Reset defaults|setting-outputTokens/);
});

test("administrators see one set of advanced settings for the 4-bit model, with no adapter switch", () => {
  const html = renderPanel(live({ diagnosticsAvailable: true }), { ...DEFAULT_SETTINGS, outputTokens: 128 });
  assert.equal((html.match(/<details/g) ?? []).length, 1);
  assert.equal((html.match(/Apply settings/g) ?? []).length, 1); assert.equal((html.match(/Reset defaults/g) ?? []).length, 1);
  assert.match(html, /id="4bit-setting-outputTokens"[^>]*value="128"/);
  assert.doesNotMatch(html, /adapter|bf16/i);
  assert.equal((html.match(/Verified context/g) ?? []).length, 1);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const match of html.matchAll(/\bfor="([^"]+)"/g)) assert.ok(ids.includes(match[1]), `Unassociated label: ${match[1]}`);
  for (const match of html.matchAll(/aria-describedby="([^"]+)"/g)) assert.ok(ids.includes(match[1]), `Missing help: ${match[1]}`);
});

test("stored per-model settings keep their 4bit entry and ignore a bf16 entry", () => {
  const stored = JSON.stringify({ bf16: { ...DEFAULT_SETTINGS, outputTokens: 256 }, "4bit": { ...DEFAULT_SETTINGS, outputTokens: 128 }, other: {} });
  assert.deepEqual(parseModelSettings(stored), { ...DEFAULT_SETTINGS, outputTokens: 128 });
  assert.deepEqual(parseModelSettings(JSON.stringify({ bf16: { ...DEFAULT_SETTINGS, outputTokens: 256 } })), DEFAULT_SETTINGS);
  assert.deepEqual(parseModelSettings(null), DEFAULT_SETTINGS); assert.deepEqual(parseModelSettings("bad JSON"), DEFAULT_SETTINGS);
  assert.deepEqual(JSON.parse(JSON.stringify(storedModelSettings({ ...DEFAULT_SETTINGS, outputTokens: 512 }))), { "4bit": { ...DEFAULT_SETTINGS, outputTokens: 512 } },
    "settings are still stored under the 4bit entry, so the storage format does not change");
});

test("an unconfigured gateway disables settings without inventing verified limits", () => {
  const connection = updateConnection(initialConnection(), { mode: "unconfigured", ready: false, limits: SETTINGS_MAX });
  const html = renderPanel(connection);
  assert.match(html, /Gateway connection not configured/);
  assert.equal((html.match(/Verified context/g) ?? []).length, 0);
  assert.equal((html.match(/<fieldset disabled/g) ?? []).length, 1);
  assert.equal(connection.lastVerifiedLimits, undefined);
});

test("a temporary outage keeps the last verified limits with honest labels", () => {
  let connection = live({ limits: { ...SETTINGS_MAX, contextTokens: 4096 } });
  connection = updateConnection(connection, { mode: "live", ready: false });
  assert.equal(connection.lastVerifiedLimits?.contextTokens, 4096);
  const html = renderPanel(connection);
  assert.match(html, /Unavailable or loading/); assert.match(html, /Using last verified limits/);
  assert.equal((html.match(/<fieldset disabled/g) ?? []).length, 0);
});

test("status refresh asks the status route once, with no model parameter", async () => {
  const pending: { url: string; resolve: (response: Response) => void }[] = []; const received: Connection[] = [];
  const fetcher: typeof fetch = input => new Promise<Response>(resolve => pending.push({ url: String(input), resolve }));
  const requests = statusRequests(value => received.push(value), () => {}, fetcher);
  const refresh = requests.refresh();
  assert.deepEqual(pending.map(p => p.url), ["/api/status"]);
  pending[0].resolve(Response.json({ model: "4bit", mode: "live", ready: true, limits: SETTINGS_MAX })); await refresh;
  assert.deepEqual(received.map(r => r.ready), [true]);
  requests.dispose();
});

test("disposed or superseded status requests cannot overwrite limits or readiness", async () => {
  const replies: ((response: Response) => void)[] = []; const received: Connection[] = [];
  const fetcher: typeof fetch = () => new Promise<Response>(resolve => replies.push(resolve));
  const old = statusRequests(status => received.push(status), () => {}, fetcher);
  const first = old.refresh(); old.dispose();
  const current = statusRequests(status => received.push(status), () => {}, fetcher);
  const second = current.refresh(); const third = current.refresh();
  replies[2](Response.json({ mode: "live", ready: true, limits: SETTINGS_MAX, diagnosticsAvailable: true })); await third;
  replies[1](Response.json({ mode: "live", ready: false })); await second;
  replies[0](Response.json({ mode: "live", ready: false, limits: { ...SETTINGS_MAX, contextTokens: 4096 }, diagnosticsAvailable: false })); await first;
  assert.equal(received.length, 1); assert.equal(received[0].ready, true);
  assert.equal(received[0].limits?.contextTokens, 102400); assert.equal(received[0].diagnosticsAvailable, true);
  current.dispose();
});
