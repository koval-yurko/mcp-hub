import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Upstream, UpstreamUnavailableError, childEnv } from "../src/upstream.ts";
import type { ServerConfig } from "../src/config.ts";
import { waitFor, text } from "./helpers.ts";

const cfg = (name: string, env: string[] = []): ServerConfig => ({
  command: process.execPath,
  args: ["test/fixtures/dummy-server.ts", name],
  env,
  allowedTools: [],
});
const running: Upstream[] = [];
const make = (name: string, c: ServerConfig, opts: ConstructorParameters<typeof Upstream>[2] = {}) => {
  const u = new Upstream(name, c, { restartDelaysMs: [50, 100], ...opts });
  running.push(u);
  u.start();
  return u;
};
after(async () => { await Promise.all(running.map((u) => u.stop())); });

test("lists and calls tools on the child", async () => {
  const u = make("alpha", cfg("alpha"));
  await waitFor(() => u.state === "up");
  assert.ok((await u.listTools()).some((t) => t.name === "echo"));
  assert.equal(text(await u.callTool("echo", { text: "hi" })), "alpha: hi");
});

test("child gets only its own env vars plus SDK defaults (FR-5)", async () => {
  const env = { ALPHA_SECRET: "a", BETA_SECRET: "b", PATH: process.env.PATH, HOME: process.env.HOME };
  const u = make("alpha", cfg("alpha", ["ALPHA_SECRET"]), { env });
  await waitFor(() => u.state === "up");
  const names: string[] = JSON.parse(text(await u.callTool("env_keys", {})));
  assert.ok(names.includes("ALPHA_SECRET"));
  assert.ok(!names.includes("BETA_SECRET"));
  // macOS adds __CF_USER_TEXT_ENCODING to any node-spawned process
  const allowed = new Set(["__CF_USER_TEXT_ENCODING", "ALPHA_SECRET", "HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"]);
  assert.deepEqual(names.filter((n) => !allowed.has(n)), []);
});

test("restarts after a crash (FR-6)", async () => {
  const u = make("alpha", cfg("alpha"));
  await waitFor(() => u.state === "up");
  await u.callTool("crash", {}).catch(() => {});
  await waitFor(() => u.state === "down");
  await waitFor(() => u.state === "up");
  assert.equal(text(await u.callTool("echo", { text: "again" })), "alpha: again");
});

test("call while down fails fast", async () => {
  const u = make("alpha", cfg("alpha"), { restartDelaysMs: [2000] });
  await waitFor(() => u.state === "up");
  await u.callTool("crash", {}).catch(() => {});
  await waitFor(() => u.state === "down");
  const t0 = Date.now();
  await assert.rejects(u.callTool("echo", { text: "x" }), UpstreamUnavailableError);
  assert.ok(Date.now() - t0 < 1000);
});

test("bad command stays down, other upstream unaffected", async () => {
  const bad = make("bad", { command: "/nonexistent", args: [], env: [], allowedTools: [] });
  const good = make("alpha", cfg("alpha"));
  await waitFor(() => good.state === "up");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(bad.state, "down");
  await assert.rejects(bad.callTool("echo", {}), UpstreamUnavailableError);
  assert.equal(text(await good.callTool("echo", { text: "ok" })), "alpha: ok");
});

test("fixedEnv wins over source env and allows empty values", () => {
  const c = { command: "x", args: [], env: ["A", "MUTATIONS"], allowedTools: ["t"],
    fixedEnv: { MUTATIONS: "", LEVEL: "WARNING" } };
  assert.deepEqual(childEnv(c, { A: "1", MUTATIONS: "send", OTHER: "2" }),
    { A: "1", MUTATIONS: "", LEVEL: "WARNING" });
});

test("child process receives an empty fixedEnv value", async () => {
  const u = make("alpha", { ...cfg("alpha"), fixedEnv: { EMPTY_ONE: "" } });
  await waitFor(() => u.state === "up");
  const names: string[] = JSON.parse(text(await u.callTool("env_keys", {})));
  assert.ok(names.includes("EMPTY_ONE"));
});

const withArgs = (name: string, ...flags: string[]): ServerConfig => {
  const c = cfg(name);
  return { ...c, args: [...c.args, ...flags] };
};

test("listTools follows nextCursor", async () => {
  const u = make("alpha", withArgs("alpha", "--paged"));
  await waitFor(() => u.state === "up");
  assert.deepEqual((await u.listTools()).map((t) => t.name),
    ["echo", "env_keys", "calls", "crash", "args", "write_thing", "health"]);
});

test("paging stops after 20 pages", async () => {
  const u = make("alpha", withArgs("alpha", "--loop-cursor"));
  await waitFor(() => u.state === "up");
  await assert.rejects(u.listTools(), /paging did not end/);
});

test("stderrKeep forwards only matching lines, cut to 300 chars", async () => {
  const lines: string[] = [];
  const u = make("alpha", { ...withArgs("alpha", "--noisy"), stderrKeep: "WARNING|ERROR" }, { stderrWrite: (l) => lines.push(l) });
  await waitFor(() => u.state === "up" && lines.length >= 2);
  assert.ok(lines.includes("[alpha] WARNING keep me"));
  assert.ok(!lines.some((l) => l.includes("secret subject")));
  const err = lines.find((l) => l.startsWith("[alpha] ERROR"))!;
  assert.ok(err.length <= 300 + "[alpha] ".length);
});

test("without stderrKeep all lines are forwarded", async () => {
  const lines: string[] = [];
  const u = make("alpha", withArgs("alpha", "--noisy"), { stderrWrite: (l) => lines.push(l) });
  await waitFor(() => lines.length >= 3);
  assert.equal(lines.length, 3);
});
