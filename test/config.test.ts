import { test } from "node:test";
import assert from "node:assert/strict";
import { hashKey, parseApiKeys, validateServers } from "../src/config.ts";

test("parseApiKeys reads name:hash:paths entries", () => {
  const h = "a".repeat(64);
  assert.deepEqual(parseApiKeys(`claude:${h}:alpha,beta;agent-1:${h}:beta`), [
    { name: "claude", hash: h, paths: ["alpha", "beta"] },
    { name: "agent-1", hash: h, paths: ["beta"] },
  ]);
});
test("parseApiKeys returns [] for empty or undefined", () => {
  assert.deepEqual(parseApiKeys(""), []);
  assert.deepEqual(parseApiKeys(undefined), []);
});
test("parseApiKeys tolerates spaces and a trailing ;", () => {
  assert.equal(parseApiKeys(` claude:${"b".repeat(64)}:alpha ; `).length, 1);
});
test("parseApiKeys rejects bad entries and names the entry number", () => {
  assert.throws(() => parseApiKeys("claude:short:alpha"), /entry 1/);
  assert.throws(() => parseApiKeys(`Claude!:${"a".repeat(64)}:alpha`), /entry 1/);
  assert.throws(() => parseApiKeys(`Claude:${"a".repeat(64)}:alpha`), /entry 1/);
  assert.throws(() => parseApiKeys(`claude:${"a".repeat(64)}:`), /entry 1/);
  assert.throws(() => parseApiKeys(`a:${"a".repeat(64)}:x;a:${"a".repeat(64)}:x`), /duplicate/);
});
test("hashKey is sha256 hex", () => {
  assert.equal(hashKey("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("validateServers reports bad names and missing env vars", () => {
  const ok = { command: "node", args: [], env: ["X_SECRET"], allowedTools: ["echo"] };
  assert.deepEqual(validateServers({ alpha: ok }, { X_SECRET: "1" }), []);
  assert.match(validateServers({ Alpha: ok }, { X_SECRET: "1" })[0], /name/);
  assert.match(validateServers({ alpha: ok }, {})[0], /X_SECRET/);
});

test("validateServers does not require fixedEnv names in env and rejects a bad stderrKeep", () => {
  const ok = { command: "node", args: [], env: [], allowedTools: ["echo"], fixedEnv: { X: "" } };
  assert.deepEqual(validateServers({ alpha: ok }, {}), []);
  assert.match(validateServers({ alpha: { ...ok, stderrKeep: "(" } }, {})[0], /stderrKeep/);
});
test("validateServers: healthAuthError must be a valid pattern and needs healthTool", () => {
  const base = { command: "x", args: [], env: [], allowedTools: ["a"] };
  assert.deepEqual(validateServers({ s: { ...base, healthTool: "a", healthAuthError: "^Auth" } }, {}), []);
  assert.match(validateServers({ s: { ...base, healthTool: "a", healthAuthError: "(" } }, {}).join(), /healthAuthError is not a valid pattern/);
  assert.match(validateServers({ s: { ...base, healthAuthError: "^Auth" } }, {}).join(), /healthAuthError needs healthTool/);
});
