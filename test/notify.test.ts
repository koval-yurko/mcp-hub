import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentPlistXml, failuresFrom, newFailures, nextState, type Failures } from "../scripts/notify.ts";

test("failuresFrom: down servers only, no starting, bad names and reasons dropped", () => {
  assert.deepEqual(failuresFrom({ status: "down", servers: {
    email: { status: "ok" }, medium: { status: "down", reason: "auth" }, x: { status: "down", reason: "starting" },
    "Bad Name": { status: "down", reason: "auth" }, y: { status: "down", reason: 'a"b' } } }), { medium: "auth" });
  assert.deepEqual(failuresFrom("garbage"), {});
});
test("newFailures: notifies a new failure 1 time, again after recovery, and on a reason change", () => {
  assert.deepEqual(newFailures({}, { medium: "auth" }), ["medium: auth"]);
  assert.deepEqual(newFailures({ medium: "auth" }, { medium: "auth" }), []);
  assert.deepEqual(newFailures({ medium: "auth" }, {}), []);
  assert.deepEqual(newFailures({}, { medium: "auth" }), ["medium: auth"]);
  assert.deepEqual(newFailures({ medium: "auth" }, { medium: "unavailable" }), ["medium: unavailable"]);
});
test("newFailures: an unreachable hub notifies 1 time", () => {
  assert.deepEqual(newFailures({}, { "mcp-hub": "unreachable" }), ["mcp-hub: unreachable"]);
  assert.deepEqual(newFailures({ "mcp-hub": "unreachable" }, { "mcp-hub": "unreachable" }), []);
});
test("agent plist: label, program, 300 s interval, log path, and plutil -lint passes", () => {
  const x = agentPlistXml({ home: "/Users/koval", repo: "/Users/koval/dev/mcp-hub", node: "/opt/node/bin/node" });
  for (const s of ["<string>com.kovalchuk.mcp-hub-notify</string>", "<string>/opt/node/bin/node</string>", "<string>scripts/notify.ts</string>",
    "<key>StartInterval</key>\n\t<integer>300</integer>", "<string>/Users/koval/Library/Logs/mcp-hub/notify.log</string>"]) assert.ok(x.includes(s), s);
  assert.ok(!x.includes("UserName"));
  const file = join(mkdtempSync(join(tmpdir(), "ntf-")), "t.plist");
  writeFileSync(file, x);
  execFileSync("plutil", ["-lint", file]);
});

const run = (bodies: unknown[]) => {
  let state: Failures = {};
  const sent: string[] = [];
  for (const b of bodies) {
    const r = nextState(state, b);
    sent.push(...r.notify);
    state = r.state;
  }
  return sent;
};
const hz = (medium: object) => ({ status: "down", servers: { medium } });
const AUTH_BODY = hz({ status: "down", reason: "auth" });
test("nextState: auth -> starting -> auth notifies 1 time", () => {
  assert.deepEqual(run([AUTH_BODY, hz({ status: "down", reason: "starting" }), AUTH_BODY]), ["medium: auth"]);
});
test("nextState: auth -> unreachable -> auth notifies mcp-hub unreachable 1 time and no second medium auth", () => {
  assert.deepEqual(run([AUTH_BODY, undefined, AUTH_BODY]), ["medium: auth", "mcp-hub: unreachable"]);
  assert.deepEqual(nextState({ medium: "auth" }, undefined).state, { medium: "auth", "mcp-hub": "unreachable" });
});
test("nextState: auth -> ok -> auth notifies 2 times", () => {
  assert.deepEqual(run([AUTH_BODY, hz({ status: "ok" }), AUTH_BODY]), ["medium: auth", "medium: auth"]);
});
