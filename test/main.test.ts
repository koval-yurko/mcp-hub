import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashKey } from "../src/config.ts";
import { waitFor } from "./helpers.ts";

const children: ChildProcess[] = [];
after(() => { for (const c of children) c.kill("SIGKILL"); });

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  return port;
}

function runMain(env: Record<string, string>) {
  const child = spawn(process.execPath, ["src/main.ts"], {
    env: { PATH: process.env.PATH ?? "", MCP_HUB_SERVERS_CONFIG: "test/fixtures/servers.config.ts", ...env },
  });
  children.push(child);
  const out = { stdout: "", stderr: "" };
  child.stdout.on("data", (d) => (out.stdout += d));
  child.stderr.on("data", (d) => (out.stderr += d));
  const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
  return { child, out, exited };
}

test("starts, smoke client passes, listens on IPv4 loopback only", async () => {
  const port = await freePort();
  const key = randomBytes(32).toString("hex");
  const { child, out, exited } = runMain({
    PORT: String(port),
    MCP_HUB_API_KEYS: `smoke:${hashKey(key)}:alpha,beta`,
  });
  await waitFor(() => out.stdout.includes("mcp-hub listening"), 10000);
  assert.ok(out.stdout.includes(`mcp-hub listening on http://127.0.0.1:${port}`));
  assert.match(out.stdout, /config: /);
  assert.ok(!out.stdout.includes("smoke:") && !out.stdout.includes(hashKey(key)));

  const base = `http://127.0.0.1:${port}`;
  const { stdout } = await promisify(execFile)(process.execPath, ["scripts/smoke.ts", base], {
    env: { PATH: process.env.PATH ?? "", MCP_HUB_KEY: key },
  });
  assert.match(stdout, /alpha: ok/);
  assert.match(stdout, /beta: ok/);

  await assert.rejects(fetch(`http://[::1]:${port}/alpha/mcp`));

  child.kill("SIGTERM");
  assert.equal(await exited, 0);
});

test("bad MCP_HUB_API_KEYS exits non-zero with the entry number", async () => {
  const { out, exited } = runMain({ PORT: String(await freePort()), MCP_HUB_API_KEYS: "bad" });
  assert.notEqual(await exited, 0);
  assert.ok((out.stdout + out.stderr).includes("MCP_HUB_API_KEYS entry 1"));
});

test("invalid PORT exits 1 before starting upstreams", async () => {
  const { out, exited } = runMain({ PORT: "abc", MCP_HUB_API_KEYS: "" });
  assert.equal(await exited, 1);
  assert.ok((out.stdout + out.stderr).includes("invalid PORT"));
});

test("port already in use exits 1 with a listen error", async () => {
  const port = await freePort();
  const env = { PORT: String(port), MCP_HUB_API_KEYS: "" };
  const first = runMain(env);
  await waitFor(() => first.out.stdout.includes("mcp-hub listening"), 10000);
  const second = runMain(env);
  assert.equal(await second.exited, 1);
  assert.ok((second.out.stdout + second.out.stderr).includes("cannot listen on"));
  first.child.kill("SIGTERM");
  await first.exited;
});

test("PID_FILE gets the process id", async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), "hub-pid-")), "hub.pid");
  const { child, out, exited } = runMain({ PORT: String(await freePort()), MCP_HUB_API_KEYS: "", PID_FILE: pidFile });
  await waitFor(() => out.stdout.includes("mcp-hub listening"), 10000);
  await waitFor(() => { try { return readFileSync(pidFile, "utf8") !== ""; } catch { return false; } });
  assert.equal(readFileSync(pidFile, "utf8"), String(child.pid));
  child.kill("SIGTERM");
  await exited;
  assert.equal(existsSync(pidFile), false);
});

test("health check runs at startup; a missing child script does not stop the hub", async () => {
  const port = await freePort();
  const { child, out, exited } = runMain({ PORT: String(port), MCP_HUB_SERVERS_CONFIG: "test/fixtures/servers.health.config.ts" });
  await waitFor(() => out.stderr.includes("[health] alpha: health failed (auth)"), 10000);
  const body = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
  assert.deepEqual(body.servers.alpha, { status: "down", reason: "auth" });
  assert.equal(body.servers.beta.status, "down");
  assert.ok(!out.stderr.includes("user@example.com"));
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
});
