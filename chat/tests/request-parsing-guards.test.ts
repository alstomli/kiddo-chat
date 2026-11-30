import { test } from "node:test";
import assert from "node:assert/strict";
import { validateInput } from "../src/lib/protocol";
import { parseServerLimits } from "../src/lib/chat-settings";

test("a request body that is an array is rejected as not a message", () => {
  assert.throws(() => validateInput([]), { message: "Please send a message." });
});

test("a conversation entry that is an array is rejected as invalid", () => {
  assert.throws(() => validateInput({ messages: [[]] }), { message: "Invalid conversation." });
});

test("gateway limits that are an array are reported as unavailable", () => {
  assert.throws(() => parseServerLimits([]), { message: "Gateway settings are unavailable. Update the gateway first." });
});
