import test from "node:test";
import assert from "node:assert/strict";
import { scheduleReset, consumeReset } from "../src/reset-deadline.js";

test("arm only the next reset, replace it and ignore stale or duplicate deliveries", async () => {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: k => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
    removeItem: k => memory.delete(k),
  };
  const calls = [];
  globalThis.$metrix = { system: async (cmd, args) => {
    calls.push([cmd, args]);
    return String(calls.length);
  } };
  const now = Math.floor(Date.now() / 1000) * 1000;
  const item = ms => ({ windows: [{ resetsAt: ms / 1000 }] });
  const items = [item(now - 1), item(now + 60000), item(now + 30000)];
  await scheduleReset(items);
  await scheduleReset(items);
  await scheduleReset([item(now + 60000)]);
  assert.deepEqual(calls, [
    ["deadline.set", { at: now + 30000 }],
    ["deadline.cancel", { id: "1" }],
    ["deadline.set", { at: now + 60000 }],
  ]);
  assert.equal(consumeReset("1"), false);
  assert.equal(consumeReset("3"), true);
  assert.equal(consumeReset("3"), false);
  await scheduleReset([item(now + 100000)]);
  await scheduleReset([]);
  assert.deepEqual(calls.at(-1), ["deadline.cancel", { id: "4" }]);
});
