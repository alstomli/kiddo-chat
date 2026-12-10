import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SETTINGS_MAX } from '../src/lib/chat-settings';

// The Chat app refuses settings above its maximums and the gateway refuses settings above its own;
// if either side's maximums move alone, a request one side allows is refused by the other.
const validation = readFileSync(join(import.meta.dirname, '..', '..', 'inference', 'gateway', 'validation.go'), 'utf8');

function goSettingsMaximums() {
  const maxBody = /^const MaxBody = (\d+)$/m.exec(validation);
  assert.ok(maxBody, 'inference/gateway/validation.go no longer declares "const MaxBody = <number>"');
  const declaration = /^var settingsMax = map\[string\]int\{(.*)\}$/m.exec(validation);
  assert.ok(declaration, 'inference/gateway/validation.go no longer declares settingsMax on one line');
  const maximums: Record<string, number> = {};
  for (const [, key, value] of declaration[1].matchAll(/"(\w+)": (\w+)/g)) {
    maximums[key] = value === 'MaxBody' ? Number(maxBody[1]) : Number(value);
  }
  return maximums;
}

test('the gateway and the Chat app agree on every settings maximum', () => {
  const { reuseCachedPrefixes: _reuse, ...chatMaximums } = SETTINGS_MAX;
  assert.deepEqual(goSettingsMaximums(), chatMaximums);
});
