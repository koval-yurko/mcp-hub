import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createApp, type Route } from "../src/app.ts";
import type { CallLogEntry } from "../src/proxy.ts";
import { hashKey } from "../src/config.ts";
import { startTestHub, waitFor, text, TEST_ALLOWED } from "./helpers.ts";

let hub: Awaited<ReturnType<typeof startTestHub>>;
const clients: Client[] = [];
before(async () => { hub = await startTestHub(); });
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await hub.close();
});

async function connect(path: string, key = hub.keys.all, baseUrl = hub.baseUrl): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/${path}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  });
  clients.push(client);
  await client.connect(transport);
  return client;
}

const initBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
});
const post = (url: string, headers: Record<string, string> = {}, body = initBody) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body,
  });

test("FR-1: each path lists only its own server's allowed tools", async () => {
  const alpha = await connect("alpha");
  const names = (await alpha.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["args", "calls", "crash", "echo", "env_keys"]);
  assert.equal(text((await alpha.callTool({ name: "echo", arguments: { text: "x" } })) as CallToolResult), "alpha: x");
  const beta = await connect("beta");
  assert.equal(text((await beta.callTool({ name: "echo", arguments: { text: "x" } })) as CallToolResult), "beta: x");
});

test("FR-2: no key, key in query, unknown key -> 401", async () => {
  for (const url of [`${hub.baseUrl}/alpha/mcp`, `${hub.baseUrl}/alpha/mcp?key=${hub.keys.all}`]) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("www-authenticate"), 'Bearer realm="mcp-hub"');
    assert.deepEqual(await r.json(), { error: "unauthorized" });
  }
  const r = await post(`${hub.baseUrl}/alpha/mcp`, { Authorization: "Bearer wrong" });
  assert.equal(r.status, 401);
  await r.body?.cancel();
});

test("FR-2: key for alpha only is 403 on beta", async () => {
  const r = await post(`${hub.baseUrl}/beta/mcp`, { Authorization: `Bearer ${hub.keys.alphaOnly}` });
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "forbidden" });
  const ok = await post(`${hub.baseUrl}/alpha/mcp`, { Authorization: `Bearer ${hub.keys.alphaOnly}` });
  assert.equal(ok.status, 200);
  await ok.body?.cancel();
});

test("FR-3: removed key stops working after restart", async () => {
  const routes = new Map<string, Route>(
    [...hub.upstreams].map(([n, upstream]) => [n, { upstream, allowedTools: TEST_ALLOWED }]),
  );
  const server = createApp({ routes, keys: [] });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address() as AddressInfo;
    const r = await post(`http://127.0.0.1:${port}/alpha/mcp`, { Authorization: `Bearer ${hub.keys.all}` });
    assert.equal(r.status, 401);
    await r.body?.cancel();
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test("FR-4: blocked tool is hidden, rejected, and never reaches the child", async () => {
  const alpha = await connect("alpha");
  assert.ok(!(await alpha.listTools()).tools.some((t) => t.name === "write_thing"));
  await assert.rejects(alpha.callTool({ name: "write_thing", arguments: {} }), (e: unknown) => {
    assert.ok(e instanceof McpError);
    assert.match(e.message, /not allowed/);
    return true;
  });
  const calls: string[] = JSON.parse(text((await alpha.callTool({ name: "calls", arguments: {} })) as CallToolResult));
  assert.ok(!calls.includes("write_thing"));
});

test("FR-6: crash in alpha does not stop beta", async () => {
  const alpha = await connect("alpha");
  const beta = await connect("beta");
  const up = hub.upstreams.get("alpha")!;
  await alpha.callTool({ name: "crash", arguments: {} }).catch(() => {});
  assert.equal(text((await beta.callTool({ name: "echo", arguments: { text: "x" } })) as CallToolResult), "beta: x");
  await waitFor(() => up.state !== "up");
  await assert.rejects(alpha.callTool({ name: "echo", arguments: { text: "x" } }), /unavailable/);
  await waitFor(() => up.state === "up");
  assert.equal(text((await alpha.callTool({ name: "echo", arguments: { text: "y" } })) as CallToolResult), "alpha: y");
});

test("routing: query string works, other shapes are 404", async () => {
  const auth = { Authorization: `Bearer ${hub.keys.all}` };
  const ok = await post(`${hub.baseUrl}/alpha/mcp?x=1`, auth);
  assert.equal(ok.status, 200);
  await ok.body?.cancel();
  for (const p of ["/alpha/mcp/", "/ALPHA/mcp", "/alpha/mcp/x", "/gamma/mcp"]) {
    const r = await post(`${hub.baseUrl}${p}`, auth);
    assert.equal(r.status, 404, p);
    assert.deepEqual(await r.json(), { error: "not found" });
  }
});

test("GET and DELETE return 405 with a JSON-RPC error body", async () => {
  for (const method of ["GET", "DELETE"]) {
    const r = await fetch(`${hub.baseUrl}/alpha/mcp`, { method, headers: { Authorization: `Bearer ${hub.keys.all}` } });
    assert.equal(r.status, 405);
    const body = await r.json();
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.error.code, -32000);
  }
});

async function withLogHub(fn: (h: typeof hub, entries: CallLogEntry[]) => Promise<void>): Promise<void> {
  const entries: CallLogEntry[] = [];
  const h = await startTestHub({ logCall: (e) => entries.push(e), forceArgs: { alpha: { args: { mark_as_read: false } } } });
  try {
    await fn(h, entries);
  } finally {
    await h.close();
  }
}

test("forceArgs override caller args", () =>
  withLogHub(async (h) => {
    const alpha = await connect("alpha", h.keys.all, h.baseUrl);
    const r = (await alpha.callTool({ name: "args", arguments: { mark_as_read: true, x: 1 } })) as CallToolResult;
    assert.deepEqual(JSON.parse(text(r)), { mark_as_read: false, x: 1 });
    const beta = await connect("beta", h.keys.all, h.baseUrl);
    const rb = (await beta.callTool({ name: "args", arguments: { mark_as_read: true } })) as CallToolResult;
    assert.deepEqual(JSON.parse(text(rb)), { mark_as_read: true });
  }));

test("one log line per call with key name, no argument values", () =>
  withLogHub(async (h, entries) => {
    const alpha = await connect("alpha", h.keys.alphaOnly, h.baseUrl);
    await alpha.callTool({ name: "echo", arguments: { text: "SECRET-TEXT-123" } });
    assert.equal(entries.length, 1);
    const [e] = entries;
    assert.deepEqual(Object.keys(e!).sort(), ["key", "ms", "path", "result", "time", "tool"]);
    assert.equal(e!.path, "alpha");
    assert.equal(e!.tool, "echo");
    assert.equal(e!.key, "alpha-only");
    assert.equal(e!.result, "ok");
    assert.equal(typeof e!.ms, "number");
    assert.equal(new Date(e!.time).toISOString(), e!.time);
    assert.ok(!JSON.stringify(entries).includes("SECRET-TEXT-123"));
    assert.ok(!JSON.stringify(entries).includes(h.keys.alphaOnly));
  }));

test("blocked, unavailable and error calls are logged with their result", () =>
  withLogHub(async (h, entries) => {
    const alpha = await connect("alpha", h.keys.all, h.baseUrl);
    await alpha.callTool({ name: "write_thing", arguments: {} }).catch(() => {});
    const r = (await alpha.callTool({ name: "nope", arguments: {} })) as CallToolResult;
    assert.equal(r.isError, true);
    const up = h.upstreams.get("alpha")!;
    await alpha.callTool({ name: "crash", arguments: {} }).catch(() => {});
    await waitFor(() => up.state !== "up");
    await alpha.callTool({ name: "echo", arguments: { text: "x" } }).catch(() => {});
    // the crash call itself may end as "error" or "unavailable" depending on timing
    assert.deepEqual(
      entries.filter((e) => e.tool !== "crash").map((e) => [e.tool, e.result]),
      [["write_thing", "blocked"], ["nope", "error"], ["echo", "unavailable"]],
    );
  }));

test("tools/list is not logged", () =>
  withLogHub(async (h, entries) => {
    const alpha = await connect("alpha", h.keys.all, h.baseUrl);
    await alpha.listTools();
    assert.equal(entries.length, 0);
  }));

test("healthz: 200 ok when all servers are up, no key needed", async () => {
  await waitFor(() => [...hub.upstreams.values()].every((u) => u.state === "up"));
  const want = { status: "ok", servers: { alpha: { status: "ok" }, beta: { status: "ok" } } };
  for (const headers of [{} as Record<string, string>, { Authorization: "Bearer wrong" }]) {
    const res = await fetch(`${hub.baseUrl}/healthz`, { headers });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), want);
  }
});

test("healthz: 503 down with reason while a server is down", async () => {
  await waitFor(() => [...hub.upstreams.values()].every((u) => u.state === "up"));
  const alpha = await connect("alpha");
  await alpha.callTool({ name: "crash", arguments: {} }).catch(() => {});
  let res = await fetch(`${hub.baseUrl}/healthz`);
  for (let i = 0; i < 200 && res.status === 200; i++) {
    await new Promise((r) => setTimeout(r, 5));
    res = await fetch(`${hub.baseUrl}/healthz`);
  }
  assert.equal(res.status, 503);
  const body = (await res.json()) as { status: string; servers: Record<string, { status: string; reason?: string }> };
  assert.equal(body.status, "down");
  assert.equal(body.servers.alpha.status, "down");
  assert.match(body.servers.alpha.reason!, /^(starting|unavailable)$/);
  assert.equal(body.servers.beta.status, "ok");
  await waitFor(() => hub.upstreams.get("alpha")!.state === "up");
});

test("healthz: only the exact path and GET", async () => {
  await waitFor(() => [...hub.upstreams.values()].every((u) => u.state === "up"));
  assert.equal((await fetch(`${hub.baseUrl}/healthz?x=1`)).status, 200);
  assert.equal((await fetch(`${hub.baseUrl}/healthz/`)).status, 404);
  assert.equal((await fetch(`${hub.baseUrl}/HEALTHZ`)).status, 404);
  assert.equal((await fetch(`${hub.baseUrl}/healthz`, { method: "POST" })).status, 405);
  const body = await (await fetch(`${hub.baseUrl}/healthz`)).text();
  assert.ok(!body.includes(hub.keys.all) && !body.includes(hashKey(hub.keys.all)));
  for (const k of Object.keys(JSON.parse(body))) assert.ok(["status", "servers"].includes(k));
});
