import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp, type Route } from "../src/app.ts";
import { checkHealth, startHealthChecks } from "../src/health.ts";
import { Upstream, UpstreamUnavailableError } from "../src/upstream.ts";
import { waitFor } from "./helpers.ts";

const AUTH = "^Authentication required";
const mk = (flags: string[]) =>
  new Upstream("alpha", { command: process.execPath, args: ["test/fixtures/dummy-server.ts", "alpha", ...flags], env: [], allowedTools: [] }, { restartDelaysMs: [50] });
const ok = mk([]);
const authFail = mk(["--health-auth-fail"]);
const genericFail = mk(["--health-error"]);
const all = [ok, authFail, genericFail];

before(async () => {
  all.forEach((u) => u.start());
  await waitFor(() => all.every((u) => u.state === "up"));
});
after(async () => {
  await Promise.all(all.map((u) => u.stop()));
});

test("checkHealth: passing tool returns undefined", async () => {
  assert.equal(await checkHealth(ok, "health", AUTH), undefined);
});
test("checkHealth: auth failure returns auth", async () => {
  assert.equal(await checkHealth(authFail, "health", AUTH), "auth");
});
test("checkHealth: other errors and no pattern return check_failed", async () => {
  assert.equal(await checkHealth(genericFail, "health", AUTH), "check_failed");
  assert.equal(await checkHealth(authFail, "health"), "check_failed");
  assert.equal(await checkHealth(ok, "no_such_tool", AUTH), "check_failed");
});
test("checkHealth: down upstream rethrows UpstreamUnavailableError", async () => {
  const down = new Upstream("down", { command: process.execPath, args: ["-e", "process.exit(1)"], env: [], allowedTools: [] }, { restartDelaysMs: [10_000] });
  await assert.rejects(checkHealth(down, "health"), UpstreamUnavailableError);
});
test("startHealthChecks: stores the reason, warns 1 line for repeated identical failures without tool text, then stops", async () => {
  const route: Route = { upstream: authFail, allowedTools: [] };
  const lines: string[] = [];
  const stop = startHealthChecks("alpha", route, { tool: "health", authError: AUTH }, { intervalMs: 20, failedIntervalMs: 20, retryMs: 10, warn: (l) => lines.push(l) });
  await waitFor(() => route.health === "auth");
  await new Promise((r) => setTimeout(r, 150));
  stop();
  assert.deepEqual(lines, ["[health] alpha: health failed (auth)"]);
  assert.ok(lines.every((l) => !l.includes("user@example.com") && !l.includes("session rejected")));
});
test("startHealthChecks: marks the route starting until the first result", async () => {
  const route: Route = { upstream: ok, allowedTools: [] };
  const stop = startHealthChecks("alpha", route, { tool: "health" }, { retryMs: 10, warn: () => {} });
  assert.equal(route.health, "starting");
  await waitFor(() => route.health === undefined);
  stop();
});
test("startHealthChecks: re-checks after failedIntervalMs when failed, after intervalMs when passed", async () => {
  const route: Route = { upstream: authFail, allowedTools: [] };
  const lines: string[] = [];
  const stop = startHealthChecks("alpha", route, { tool: "health", authError: AUTH }, { intervalMs: 1e9, failedIntervalMs: 30, retryMs: 10, warn: (l) => lines.push(l) });
  await waitFor(() => route.health === "auth");
  route.upstream = ok;
  await waitFor(() => route.health === undefined);
  route.upstream = authFail;
  await new Promise((r) => setTimeout(r, 150));
  stop();
  assert.deepEqual(lines, ["[health] alpha: health failed (auth)", "[health] alpha: ok"]);
  assert.equal(route.health, undefined);
});
test("startHealthChecks: logs again when the failure reason changes", async () => {
  const route: Route = { upstream: authFail, allowedTools: [] };
  const lines: string[] = [];
  const stop = startHealthChecks("alpha", route, { tool: "health", authError: AUTH }, { failedIntervalMs: 20, retryMs: 10, warn: (l) => lines.push(l) });
  await waitFor(() => route.health === "auth");
  route.upstream = genericFail;
  await waitFor(() => route.health === "check_failed");
  await new Promise((r) => setTimeout(r, 100));
  stop();
  assert.deepEqual(lines, ["[health] alpha: health failed (auth)", "[health] alpha: health failed (check_failed)"]);
});
test("startHealthChecks: a recovered server clears health and logs ok 1 time", async () => {
  const route: Route = { upstream: ok, allowedTools: [], health: "auth" };
  const lines: string[] = [];
  const stop = startHealthChecks("alpha", route, { tool: "health" }, { intervalMs: 50, retryMs: 10, warn: (l) => lines.push(l) });
  await waitFor(() => route.health === undefined);
  await new Promise((r) => setTimeout(r, 150));
  stop();
  assert.deepEqual(lines, ["[health] alpha: ok"]);
});
test("startHealthChecks waits while the upstream is not up", async () => {
  const down = new Upstream("down", { command: process.execPath, args: ["-e", "process.exit(1)"], env: [], allowedTools: [] }, { restartDelaysMs: [10_000] });
  const route: Route = { upstream: down, allowedTools: [] };
  const lines: string[] = [];
  const stop = startHealthChecks("down", route, { tool: "health" }, { intervalMs: 50, retryMs: 10, warn: (l) => lines.push(l) });
  await new Promise((r) => setTimeout(r, 100));
  stop();
  assert.equal(route.health, "starting");
  assert.deepEqual(lines, []);
});
test("healthz: an up server with a failed check is down with that reason, without tool text", async () => {
  const routes = new Map<string, Route>([["alpha", { upstream: authFail, allowedTools: [], health: "auth" }], ["beta", { upstream: ok, allowedTools: [] }], ["gamma", { upstream: ok, allowedTools: [], health: "starting" }]]);
  const server = createApp({ routes, keys: [], logCall: () => {} });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/healthz`);
  const raw = await res.text();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  assert.equal(res.status, 503);
  assert.deepEqual(JSON.parse(raw), { status: "down", servers: { alpha: { status: "down", reason: "auth" }, beta: { status: "ok" }, gamma: { status: "down", reason: "starting" } } });
  assert.ok(!raw.includes("user@example.com"));
});
