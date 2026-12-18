import { test } from "node:test";
import assert from "node:assert/strict";
import { hashKey } from "../src/config.ts";
import { authenticate } from "../src/auth.ts";

const key = "k".repeat(43);
const keys = [{ name: "agent", hash: hashKey(key), paths: ["alpha"] }];
test("valid key on allowed path", () =>
  assert.deepEqual(authenticate(`Bearer ${key}`, "alpha", keys), { ok: true, keyName: "agent" }));
test("scheme is case-insensitive and spaces are trimmed", () =>
  assert.equal(authenticate(`  bearer   ${key} `, "alpha", keys).ok, true));
test("missing header is 401", () =>
  assert.deepEqual(authenticate(undefined, "alpha", keys), { ok: false, status: 401 }));
test("unknown key is 401", () =>
  assert.deepEqual(authenticate("Bearer nope", "alpha", keys), { ok: false, status: 401 }));
test("non-Bearer scheme is 401", () =>
  assert.deepEqual(authenticate(`Basic ${key}`, "alpha", keys), { ok: false, status: 401 }));
test("known key on a path it does not allow is 403", () =>
  assert.deepEqual(authenticate(`Bearer ${key}`, "beta", keys), { ok: false, status: 403 }));
