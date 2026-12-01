import assert from "node:assert/strict";
import { test } from "node:test";
import { hasOnlyKeys, isOneOf, isRecord, optionalBoolean, optionalString } from "../src/lib/narrowing";

test("hasOnlyKeys accepts records whose keys are all allowed", () => {
  assert.equal(hasOnlyKeys({}, ["a"]), true);
  assert.equal(hasOnlyKeys({ a: 1 }, ["a", "b"]), true);
  assert.equal(hasOnlyKeys({ a: 1, b: undefined }, ["a", "b"]), true);
});

test("hasOnlyKeys rejects any key outside the allowed list", () => {
  assert.equal(hasOnlyKeys({ a: 1, c: 2 }, ["a", "b"]), false);
  assert.equal(hasOnlyKeys({ a: 1 }, []), false);
});

test("optionalString keeps strings and drops everything else", () => {
  assert.equal(optionalString("text"), "text");
  assert.equal(optionalString(""), "");
  for (const value of [undefined, null, 0, true, {}, ["a"]]) assert.equal(optionalString(value), undefined);
});

test("optionalBoolean keeps booleans and drops everything else", () => {
  assert.equal(optionalBoolean(true), true);
  assert.equal(optionalBoolean(false), false);
  for (const value of [undefined, null, 0, 1, "true", {}]) assert.equal(optionalBoolean(value), undefined);
});

test("isRecord accepts plain and null-prototype objects", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ a: 1 }), true);
  assert.equal(isRecord(Object.create(null)), true);
});

test("isRecord rejects null, arrays and primitives", () => {
  for (const value of [null, undefined, [], [1], "text", 0, 1, true, Symbol("s"), 1n]) {
    assert.equal(isRecord(value), false);
  }
});

test("isOneOf accepts only members of the allowed list", () => {
  const modes = ["off", "auto", "always"] as const;
  assert.equal(isOneOf(modes, "auto"), true);
  assert.equal(isOneOf(modes, "never"), false);
  assert.equal(isOneOf(modes, ""), false);
});

test("isOneOf rejects non-string values", () => {
  const modes = ["off", "auto"] as const;
  for (const value of [undefined, null, 0, {}, ["off"], true]) {
    assert.equal(isOneOf(modes, value), false);
  }
});

test("isOneOf narrows to the union", () => {
  const modes = ["off", "auto"] as const;
  const value: unknown = "off";
  if (isOneOf(modes, value)) {
    const narrowed: "off" | "auto" = value;
    assert.equal(narrowed, "off");
  } else {
    assert.fail("expected a member");
  }
});
