import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { IMAGE_SIZES, MAX_IMAGE_PROMPT_LENGTH } from '../src/lib/image-generation';

// The gateway writes the image-prompt event and the Chat app re-validates it; if either side's
// limits move alone, every picture of that size or length ends the reply as unreadable.
const gateway = readFileSync(join(import.meta.dirname, '..', '..', 'inference', 'gateway', 'image_prompt.go'), 'utf8');

function goConstant(name: string) {
  const match = new RegExp(`^const ${name} = (\\d+)$`, 'm').exec(gateway);
  assert.ok(match, `inference/gateway/image_prompt.go no longer declares "const ${name} = <number>"`);
  return Number(match[1]);
}

function goShapeSizes() {
  const match = /^var imageShapes = map\[string\]\[2\]int\{(.*)\}$/m.exec(gateway);
  assert.ok(match, 'inference/gateway/image_prompt.go no longer declares imageShapes on one line');
  return [...match[1].matchAll(/"(\w+)": \{(\d+), (\d+)\}/g)].map(([, , width, height]) => `${width}x${height}`);
}

test('the gateway and the Chat app agree on the image prompt length limit', () => {
  assert.equal(goConstant('maxImagePromptLength'), MAX_IMAGE_PROMPT_LENGTH);
});

test('the gateway offers exactly the picture sizes the Chat app accepts', () => {
  const gatewaySizes = goShapeSizes();
  assert.equal(gatewaySizes.length, 3, 'square, portrait and landscape');
  assert.deepEqual(gatewaySizes.sort(), IMAGE_SIZES.map(size => `${size.width}x${size.height}`).sort());
});
