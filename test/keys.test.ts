import { test } from "node:test";
import assert from "node:assert/strict";
import { addKey, listKeys, removeKey } from "../src/keys.ts";
import { hashKey, parseApiKeys } from "../src/config.ts";

const env = "PORT=8787\n# comment\nMCP_HUB_API_KEYS=\nMCP_EMAIL_SERVER_PASSWORD=secret\n";
const keysLine = (text: string) => text.split("\n").find((l) => l.startsWith("MCP_HUB_API_KEYS="))!;

test("addKey appends a hash entry and leaves other lines unchanged", () => {
  const out = addKey(addKey(env, "claude-email", ["email"], "k1"), "agent-medium", ["medium"], "k2");
  assert.equal(keysLine(out), `MCP_HUB_API_KEYS=claude-email:${hashKey("k1")}:email;agent-medium:${hashKey("k2")}:medium`);
  assert.deepEqual(out.split("\n").filter((l) => !l.startsWith("MCP_HUB_API_KEYS=")), env.split("\n").filter((l) => !l.startsWith("MCP_HUB_API_KEYS=")));
  assert.equal(parseApiKeys(keysLine(out).slice("MCP_HUB_API_KEYS=".length)).length, 2);
  assert.ok(!out.includes("k1:") && !out.includes(":k2"));
});

test("addKey creates the line when it is missing", () => {
  const out = addKey("PORT=8787\n", "dev", ["alpha", "beta"], "k");
  assert.equal(keysLine(out), `MCP_HUB_API_KEYS=dev:${hashKey("k")}:alpha,beta`);
  assert.ok(out.startsWith("PORT=8787\n"));
});

test("addKey rejects a duplicate name and bad names or paths", () => {
  const one = addKey(env, "claude-email", ["email"], "k1");
  assert.throws(() => addKey(one, "claude-email", ["email"], "k2"), /already exists/);
  assert.throws(() => addKey(env, "Claude", ["email"], "k"), /name/);
  assert.throws(() => addKey(env, "ok", ["email", ""], "k"), /path/);
});

test("removeKey drops only that entry and fails on an unknown name", () => {
  const two = addKey(addKey(env, "a", ["email"], "k1"), "b", ["email"], "k2");
  assert.equal(keysLine(removeKey(two, "a")), `MCP_HUB_API_KEYS=b:${hashKey("k2")}:email`);
  assert.equal(keysLine(removeKey(removeKey(two, "a"), "b")), "MCP_HUB_API_KEYS=");
  assert.throws(() => removeKey(two, "c"), /no key named "c"/);
});

test("listKeys returns names and paths only", () => {
  const out = addKey(env, "claude-email", ["email"], "k1");
  assert.deepEqual(listKeys(out), [{ name: "claude-email", paths: ["email"] }]);
  assert.deepEqual(listKeys("PORT=1\n"), []);
});
