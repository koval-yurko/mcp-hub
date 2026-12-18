# M1 Connection Proof Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2 dummy stdio MCP servers on `/alpha/mcp` and `/beta/mcp`, behind static API keys, reachable through the Cloudflare Tunnel at `https://mcp.kovalchuk.win`, connected from Claude and from 1 agent. FR-1 to FR-6 pass.

**Architecture:** 1 Node.js process (`node:http`, no web framework). For each configured server, an `Upstream` runs the stdio child through the MCP SDK `Client` and restarts it with backoff. Each HTTP request on `/<name>/mcp` is checked for an API key, then handled by a new stateless SDK `Server` + `StreamableHTTPServerTransport` (JSON responses, no sessions) that forwards `tools/list` (filtered) and `tools/call` (checked) to that `Upstream`.

**Tech Stack:** Node.js 24 (runs `.ts` directly by type stripping, no build step), `@modelcontextprotocol/sdk` 1.32.3 (exact pin; 1.30.1 has high-severity advisories), `node:test`, TypeScript for `tsc --noEmit` only, `cloudflared`.

**Spec:** [docs/PRD.md](../../PRD.md), milestone M1 (section 12), FR-1 to FR-6 (section 7), sections 8, 10.2.

## Global Constraints

- The app listens on `127.0.0.1` only (PRD 6.2). Port from `PORT`, default `8787`.
- The key is read only from `Authorization: Bearer <key>`. Never from the URL or a query parameter (PRD FR-2, section 8).
- Config stores only SHA-256 hex hashes of keys. Compare with `crypto.timingSafeEqual` (FR-3).
- Each key has at least 32 random bytes (PRD 10.2).
- Never log keys, tool arguments or tool results (PRD 11).
- A child gets only the env vars named in its config entry, plus the SDK's safe defaults `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER` (FR-5; the SDK adds these and they hold no secrets).
- Secrets live in `.env` (mode `600`, git-ignored). Load it with `node --env-file=.env`. No `dotenv`.
- Public base URL: `https://mcp.kovalchuk.win`.
- Server names match `^[a-z0-9-]+$`. A path is `/<name>/mcp`, exactly.
- Runtime dependency: only `@modelcontextprotocol/sdk`. Dev dependencies: `typescript`, `@types/node`.

## Review Focus

1. A tool call while a child is down or restarting must return an MCP error quickly, not hang the HTTP request. Test in Task 3 (`call while down fails fast`).
2. A child command that cannot start at all (wrong path) must not stop the app or the other path. Test in Task 3 (`bad command stays down, other upstream unaffected`) and Task 4.
3. `Authorization` scheme case (`bearer`, `Bearer`) and surrounding spaces must work. Claude and agents may differ. Test in Task 2.
4. A query string on a valid path (`/alpha/mcp?x=1`) still routes. Any other shape (`/alpha/mcp/`, `/ALPHA/mcp`, `/alpha/mcp/x`) is `404`. Test in Task 4.
5. `GET` and `DELETE` on a path (clients probe these for SSE and session end) return `405` with a JSON-RPC error body, not a crash or a hang. Test in Task 4.

---

## File Structure

| File | Responsibility |
|---|---|
| `package.json`, `tsconfig.json` | Scripts, deps, type check settings |
| `servers.config.ts` | The server entries (M1: `alpha`, `beta` dummies) |
| `src/config.ts` | Types, `parseApiKeys`, `validateServers` |
| `src/keygen.ts` | CLI: make a key, print the `.env` entry |
| `src/auth.ts` | `authenticate` |
| `src/upstream.ts` | `Upstream`: child process, client, restart with backoff |
| `src/proxy.ts` | `createProxyServer`: allowlist filter and forward |
| `src/app.ts` | `createApp`: HTTP routing, auth, stateless transport |
| `src/main.ts` | Read env, start upstreams, listen |
| `scripts/smoke.ts` | The "agent" for M1: calls both paths with a key |
| `test/fixtures/dummy-server.ts` | Dummy stdio MCP server used by tests and M1 |
| `test/helpers.ts` | `startTestHub` |
| `test/*.test.ts` | Tests |
| `deploy/cloudflared/config.example.yml` | Tunnel ingress template |
| `docs/runbooks/m1-connection-proof.md` | Owner steps for M1 |

---

### Task 1: Project setup, config types, API key parsing and keygen

**Files:**
- Create: `package.json`, `tsconfig.json`, `src/config.ts`, `src/keygen.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Produces:
  - `interface ServerConfig { command: string; args: string[]; env: string[]; allowedTools: string[]; cwd?: string }`
  - `type ServersConfig = Record<string, ServerConfig>`
  - `interface ApiKey { name: string; hash: string /* 64 lowercase hex */; paths: string[] /* server names */ }`
  - `parseApiKeys(value: string | undefined): ApiKey[]`
  - `validateServers(servers: ServersConfig, env: NodeJS.ProcessEnv): string[]` (list of problems; empty when valid)
  - `hashKey(key: string): string` (SHA-256 hex)

- [ ] **Step 1: Create `package.json` and `tsconfig.json`**

`package.json`: `"type": "module"`, `"private": true`, `"engines": {"node": ">=24"}`, dependency `"@modelcontextprotocol/sdk": "1.32.3"`, dev deps `typescript`, `@types/node@^24`. Scripts:

```json
{
  "start": "node --env-file=.env src/main.ts",
  "test": "node --test \"test/**/*.test.ts\"",
  "typecheck": "tsc --noEmit",
  "keygen": "node src/keygen.ts",
  "smoke": "node scripts/smoke.ts"
}
```

`tsconfig.json`: `"module": "nodenext"`, `"target": "es2024"`, `"strict": true`, `"noEmit": true`, `"allowImportingTsExtensions": true`, `"verbatimModuleSyntax": true`, `"erasableSyntaxOnly": true`, include `src`, `test`, `scripts`, `servers.config.ts`. Imports between local files use the `.ts` extension.

Run: `npm install` then `npm run typecheck`. Expected: exit 0.

- [ ] **Step 2: Write the failing tests in `test/config.test.ts`**

```ts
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
  assert.throws(() => parseApiKeys(`claude:${"a".repeat(64)}:`), /entry 1/);
  assert.throws(() => parseApiKeys(`a:${"a".repeat(64)}:x;a:${"a".repeat(64)}:x`), /duplicate/);
});
test("hashKey is sha256 hex", () => {
  assert.equal(hashKey("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("validateServers reports bad names, missing env vars and unknown key paths", () => {
  const ok = { command: "node", args: [], env: ["X_SECRET"], allowedTools: ["echo"] };
  assert.deepEqual(validateServers({ alpha: ok }, { X_SECRET: "1" }), []);
  assert.match(validateServers({ Alpha: ok }, { X_SECRET: "1" })[0], /name/);
  assert.match(validateServers({ alpha: ok }, {})[0], /X_SECRET/);
});
```

Error messages never include a hash or key value.

- [ ] **Step 3: Run the tests.** Run: `npm test`. Expected: FAIL, `parseApiKeys` not defined.

- [ ] **Step 4: Implement `src/config.ts`.** Entries split on `;`, fields on `:`, paths on `,`. Name `^[a-z0-9-]+$`, hash `^[0-9a-f]{64}$` (lowercase the input first). `validateServers` checks the name pattern, that `allowedTools` is non-empty, and that every `env` name is set (non-empty) in `env`. Message format: `server "alpha": env var X_SECRET is not set`.

- [ ] **Step 5: Implement `src/keygen.ts`.** Usage: `npm run keygen -- <name> <path1,path2>`. Makes `randomBytes(32).toString("base64url")`. Prints the plain key 1 time and the `.env` entry `<name>:<hash>:<paths>`, with a line saying the plain key is not stored. Validate `name` and paths with the same patterns as `parseApiKeys`.

Run: `npm run keygen -- test alpha,beta`. Expected: a 43-char key and an entry that `parseApiKeys` accepts.

- [ ] **Step 6: Run tests and type check.** Run: `npm test && npm run typecheck`. Expected: PASS, exit 0.

- [ ] **Step 7: Commit.** `git add package.json package-lock.json tsconfig.json src/config.ts src/keygen.ts test/config.test.ts && git commit -m "feat: config types, API key parsing and keygen"`

---

### Task 2: API key check

**Files:**
- Create: `src/auth.ts`
- Test: `test/auth.test.ts`

**Interfaces:**
- Consumes: `ApiKey`, `hashKey` from Task 1.
- Produces: `authenticate(authorization: string | undefined, server: string, keys: ApiKey[]): { ok: true; keyName: string } | { ok: false; status: 401 | 403 }`

- [ ] **Step 1: Write the failing tests in `test/auth.test.ts`**

```ts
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
```

- [ ] **Step 2: Run tests.** Run: `npm test`. Expected: FAIL, `authenticate` not defined.

- [ ] **Step 3: Implement `authenticate` in `src/auth.ts`.** Hash the presented key, then compare against every stored hash with `timingSafeEqual` on the hex buffers (do not stop at the first match). Never log the header.

- [ ] **Step 4: Run tests.** Run: `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: static API key check"` (with `src/auth.ts`, `test/auth.test.ts`).

---

### Task 3: Dummy server and upstream supervisor

**Files:**
- Create: `test/fixtures/dummy-server.ts`, `src/upstream.ts`, `test/helpers.ts` (`waitFor`, `text`)
- Test: `test/upstream.test.ts`

**Interfaces:**
- Consumes: `ServerConfig` from Task 1.
- Produces:
  - `class UpstreamUnavailableError extends Error`
  - `class Upstream` with `constructor(name: string, config: ServerConfig, opts?: { restartDelaysMs?: number[]; env?: NodeJS.ProcessEnv })`, `start(): void` (non-blocking), `readonly state: "starting" | "up" | "down"`, `listTools(): Promise<Tool[]>`, `callTool(name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult>`, `stop(): Promise<void>`. `Tool` and `CallToolResult` are the SDK types from `@modelcontextprotocol/sdk/types.js`.
  - `childEnv(config: ServerConfig, source: NodeJS.ProcessEnv): Record<string, string>`
  - Dummy server: `node test/fixtures/dummy-server.ts <name>`. Tools: `echo {text}` returns `<name>: <text>`; `env_keys` returns a JSON array of its env var names; `calls` returns a JSON array of tool names it received, in order; `crash` exits with code 1; `write_thing` returns `written` (stands in for a write tool, never allowlisted). It uses the SDK low-level `Server` and `StdioServerTransport`, with plain JSON Schema (no `zod` import).

- [ ] **Step 1: Write the dummy server** with the tools above. Run: `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' | node test/fixtures/dummy-server.ts alpha`. Expected: 1 JSON-RPC result line.

- [ ] **Step 2: Write the failing tests in `test/upstream.test.ts`**

Use `cfg(name, env = [])` = `{ command: process.execPath, args: ["test/fixtures/dummy-server.ts", name], env, allowedTools: [] }` and short delays `restartDelaysMs: [50, 100]`. Each test calls `stop()` in `after`.

```ts
test("lists and calls tools on the child", async () => {
  const u = new Upstream("alpha", cfg("alpha"), { restartDelaysMs: [50] }); u.start();
  await waitFor(() => u.state === "up");
  assert.ok((await u.listTools()).some(t => t.name === "echo"));
  assert.equal(text(await u.callTool("echo", { text: "hi" })), "alpha: hi");
});
test("child gets only its own env vars plus SDK defaults (FR-5)", async () => {
  const env = { ALPHA_SECRET: "a", BETA_SECRET: "b", PATH: process.env.PATH, HOME: process.env.HOME };
  const u = new Upstream("alpha", cfg("alpha", ["ALPHA_SECRET"]), { env }); u.start();
  await waitFor(() => u.state === "up");
  const names: string[] = JSON.parse(text(await u.callTool("env_keys", {})));
  assert.ok(names.includes("ALPHA_SECRET"));
  assert.ok(!names.includes("BETA_SECRET"));
  const allowed = new Set(["ALPHA_SECRET", "HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"]);
  assert.deepEqual(names.filter(n => !allowed.has(n)), []);
});
test("restarts after a crash (FR-6)", async () => {
  // call "crash", expect state "down", then waitFor state "up" and echo works again
});
test("call while down fails fast", async () => {
  // after "crash", callTool("echo") rejects with UpstreamUnavailableError within 1000 ms
});
test("bad command stays down, other upstream unaffected", async () => {
  // Upstream("bad", { command: "/nonexistent", ... }) and a good "alpha": after 300 ms
  // bad.state === "down", bad.callTool rejects with UpstreamUnavailableError, alpha echo works
});
```

`waitFor(cond, timeoutMs = 5000)` and `text(result)` (first text content) live in `test/helpers.ts`.

macOS note: the env of a process started by `node` may include `__CF_USER_TEXT_ENCODING`. If it appears, add it to the `allowed` set with a comment. Do not widen the check in any other way.

- [ ] **Step 3: Run tests.** Run: `npm test`. Expected: FAIL, `Upstream` not defined.

- [ ] **Step 4: Implement `src/upstream.ts`.**
  - `childEnv` copies only `config.env` names from `source`. The SDK adds its safe defaults itself.
  - `start()` runs a loop: make `StdioClientTransport({ command, args, env: childEnv(...), cwd, stderr: "pipe" })` and `Client`, `connect`, set `up`. On transport `onclose` or connect failure: set `down`, wait the next delay, try again. Default delays `[1000, 2000, 5000, 10000, 30000]`, then stay at the last one. Reset to the first delay after 60 s up.
  - Child `stderr`: forward each line to the app's stderr with the prefix `[<name>] `. Do not parse it.
  - `listTools`/`callTool` throw `UpstreamUnavailableError("server <name> is unavailable")` when the state is not `up`.
  - `stop()` ends the loop and closes the client.

- [ ] **Step 5: Run tests.** Run: `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Commit.** `git commit -m "feat: upstream supervisor with restart and env isolation"` (with the 5 files).

---

### Task 4: Proxy server and HTTP app

**Files:**
- Create: `src/proxy.ts`, `src/app.ts`
- Modify: `test/helpers.ts` (add `startTestHub`)
- Test: `test/app.test.ts`

**Interfaces:**
- Consumes: `Upstream`, `UpstreamUnavailableError` (Task 3), `authenticate` (Task 2), `ApiKey`, `hashKey` (Task 1).
- Produces:
  - `createProxyServer(name: string, upstream: Upstream, allowedTools: string[]): Server` (SDK low-level `Server` from `@modelcontextprotocol/sdk/server/index.js`, capabilities `{ tools: {} }`, server info `{ name: "mcp-hub/<name>", version: "0.1.0" }`).
  - `interface Route { upstream: Upstream; allowedTools: string[] }`
  - `createApp(opts: { routes: Map<string, Route>; keys: ApiKey[] }): http.Server`
  - `startTestHub(): Promise<{ baseUrl: string; keys: { all: string; alphaOnly: string }; upstreams: Map<string, Upstream>; close(): Promise<void> }>`: routes `alpha` and `beta` (dummy servers, allowlist `["echo", "env_keys", "calls", "crash"]`), 2 keys from `randomBytes(32)`, listening on `127.0.0.1:0`, waits until both upstreams are `up`.

- [ ] **Step 1: Write the failing tests in `test/app.test.ts`**

Connect with the SDK `Client` and `StreamableHTTPClientTransport(new URL(`${baseUrl}/alpha/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } })`. Raw checks use `fetch`.

```ts
test("FR-1: each path lists only its own server's allowed tools", async () => {
  // alpha: tool names sorted === ["calls", "crash", "echo", "env_keys"]; echo returns "alpha: x"
  // beta: echo returns "beta: x"
});
test("FR-2: no key, key in query, unknown key -> 401", async () => {
  for (const url of [`${baseUrl}/alpha/mcp`, `${baseUrl}/alpha/mcp?key=${keys.all}`]) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(r.status, 401);
  }
  // Authorization: Bearer wrong -> 401
});
test("FR-2: key for alpha only is 403 on beta", async () => { /* status 403 */ });
test("FR-3: removed key stops working after restart", async () => {
  // createApp with keys = [] using the same routes -> the old key gets 401
});
test("FR-4: blocked tool is hidden, rejected, and never reaches the child", async () => {
  // tools/list on alpha has no "write_thing"
  // callTool("write_thing") rejects with an McpError whose message contains 'not allowed'
  // callTool("calls") result does not include "write_thing"
});
test("FR-6: crash in alpha does not stop beta", async () => {
  // call alpha "crash" (ignore its error), beta echo works at once,
  // alpha echo rejects (unavailable), then waitFor alpha echo to work again
});
test("routing: query string works, other shapes are 404", async () => {
  // POST /alpha/mcp?x=1 with valid key and an initialize body -> 200
  // /alpha/mcp/, /ALPHA/mcp, /alpha/mcp/x, /gamma/mcp -> 404 (with a valid key)
});
test("GET and DELETE return 405 with a JSON-RPC error body", async () => {
  // with a valid key: status 405, JSON body has jsonrpc "2.0" and error.code -32000
});
```

- [ ] **Step 2: Run tests.** Run: `npm test`. Expected: FAIL, `createApp` not defined.

- [ ] **Step 3: Implement `createProxyServer` in `src/proxy.ts`.**
  - `tools/list`: `upstream.listTools()` filtered to `allowedTools`.
  - `tools/call`: if the name is not in `allowedTools`, throw `McpError(ErrorCode.InvalidParams, 'Tool "<tool>" is not allowed on /<name>/mcp')` before any upstream call. Otherwise return `upstream.callTool(...)`.
  - `UpstreamUnavailableError` becomes `McpError(ErrorCode.InternalError, "server <name> is unavailable, retrying")`.

- [ ] **Step 4: Implement `createApp` in `src/app.ts`.** Order for each request:
  1. Route on `new URL(req.url, "http://x").pathname` against `^/([a-z0-9-]+)/mcp$`, then look the name up in `routes`. No match: `404` JSON `{"error":"not found"}`.
  2. `authenticate(req.headers.authorization, name, keys)`. On failure: the status, header `WWW-Authenticate: Bearer realm="mcp-hub"`, JSON `{"error":"unauthorized"}` or `{"error":"forbidden"}`.
  3. Not `POST`: `405` with `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Method not allowed."},"id":null}`.
  4. `POST`: new `createProxyServer(...)` and `new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`; `await server.connect(transport)`; `await transport.handleRequest(req, res)`; on `res` `close`, close both.

  Unexpected errors: `500` JSON-RPC error, and log only the error message.

- [ ] **Step 5: Run tests.** Run: `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Commit.** `git commit -m "feat: per-path MCP proxy with allowlist and key check"` (with the 4 files).

---

### Task 5: Entry point, M1 server config and smoke client

**Files:**
- Create: `src/main.ts`, `servers.config.ts`, `scripts/smoke.ts`
- Modify: `.env.example` (add the M1 note below)
- Test: `test/main.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `servers.config.ts`: `export default { alpha: {...}, beta: {...} } satisfies ServersConfig`, both running `test/fixtures/dummy-server.ts`, allowlist `["echo"]`. M3 and M4 replace them.
  - `npm start`: listens on `HOST` (default `127.0.0.1`) and `PORT` (default `8787`). Prints `mcp-hub listening on http://127.0.0.1:8787 (paths: /alpha/mcp, /beta/mcp; keys: N)`, without key names or hashes.
  - `npm run smoke -- <baseUrl>`: reads the key from env `MCP_HUB_KEY` (not argv, so it stays out of shell history and `ps`). For each path it lists tools and calls `echo`. Prints 1 line per path and exits non-zero on any failure.

- [ ] **Step 1: Write the failing test in `test/main.test.ts`.** Find a free port with `net.createServer().listen(0)`, close it, and start `node src/main.ts` as a child with that `PORT`. Set env `MCP_HUB_API_KEYS` to 1 generated entry. Assertions:
  - stdout has `mcp-hub listening on http://127.0.0.1:<port>`.
  - `MCP_HUB_KEY=<key> node scripts/smoke.ts http://127.0.0.1:<port>` exits 0, and stdout has `alpha: ok` and `beta: ok`.
  - With `HOST` unset, a request to `http://[::1]:<port>/alpha/mcp` fails (the app does not listen on other addresses).
  - With `MCP_HUB_API_KEYS="bad"`, `main.ts` exits non-zero and prints `MCP_HUB_API_KEYS entry 1`.

- [ ] **Step 2: Run tests.** Run: `npm test`. Expected: FAIL.

- [ ] **Step 3: Implement `src/main.ts`.** Parse keys (on error print the message and exit 1). Run `validateServers` (on problems print them and exit 1). If there are 0 keys, print a warning that every request will get `401`. Start 1 `Upstream` per entry, build routes, `createApp`, listen. On `SIGTERM` and `SIGINT`: close the server, stop the upstreams, exit 0.

- [ ] **Step 4: Implement `scripts/smoke.ts`** as described in Interfaces.

- [ ] **Step 5: Add to `.env.example`** under the API keys block: `# M1: npm run keygen -- claude alpha,beta ; npm run keygen -- agent-smoke alpha,beta`.

- [ ] **Step 6: Run tests.** Run: `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Commit.** `git commit -m "feat: entry point, M1 dummy config and smoke client"`

---

### Task 6: Tunnel, Claude connectors and M1 acceptance

This task has owner steps (accounts and browser). The builder writes the runbook and the template, then does the checks with the owner.

**Files:**
- Create: `deploy/cloudflared/config.example.yml`, `docs/runbooks/m1-connection-proof.md`

- [ ] **Step 1: Write `deploy/cloudflared/config.example.yml`**

```yaml
tunnel: <TUNNEL_ID>
credentials-file: /Users/<user>/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: mcp.kovalchuk.win
    service: http://127.0.0.1:8787
  - service: http_status:404
```

- [ ] **Step 2: Write `docs/runbooks/m1-connection-proof.md`** with these steps, each marked (owner) or (builder):
  1. (owner) `cloudflared tunnel login`, and pick the `kovalchuk.win` zone in the browser.
  2. (builder) `cloudflared tunnel create mcp-hub`, then `cloudflared tunnel route dns mcp-hub mcp.kovalchuk.win`. Copy the template to `~/.cloudflared/config.yml` and fill in the ID.
  3. (owner) `npm run keygen -- claude alpha,beta` and `npm run keygen -- agent-smoke alpha,beta`. Put both entries, joined with `;`, in `MCP_HUB_API_KEYS` in `.env`. Keep the 2 plain keys in a password manager.
  4. (builder) Terminal 1: `npm start`. Terminal 2: `cloudflared tunnel run mcp-hub`. (launchd comes in M5.)
  5. (builder) Outside check: `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/alpha/mcp` prints `401`.
  6. (owner) Agent check: `MCP_HUB_KEY=<agent-smoke key> npm run smoke -- https://mcp.kovalchuk.win` prints `alpha: ok` and `beta: ok`.
  7. (owner) Claude: Settings → Connectors → Add custom connector. URL `https://mcp.kovalchuk.win/alpha/mcp`. Auth: static header, name `authorization`, value `Bearer <claude key>`. Do the same for `/beta/mcp`. In a new chat, ask Claude to call `echo` on each connector. Expected replies: `alpha: …` and `beta: …`.
  8. (owner) If step 7 shows no static header option, stop. Report it (PRD section 8, M1 check).

- [ ] **Step 3: Run the runbook with the owner.** Done when steps 5, 6 and 7 pass. Write the result (date, pass or fail per step, no keys) at the end of the runbook.

- [ ] **Step 4: Commit.** `git commit -m "docs: M1 tunnel template and runbook with results"`

---

## M1 done when

- `npm test` and `npm run typecheck` pass (FR-1 to FR-6, Review Focus 1 to 5).
- Runbook steps 5, 6 and 7 pass through `https://mcp.kovalchuk.win`.
