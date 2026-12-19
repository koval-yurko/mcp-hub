# M4 Medium Path Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve `medium-reader-mcp` read-only at `/medium/mcp`. Detect expired Medium cookies with an `auth_status` check every 6 hours, and show 1 macOS notification for each new failure.

**Architecture:** A pinned, locally built copy of `medium-reader-mcp` runs as 1 more stdio child from `servers.config.ts`, with no new proxy code (FR-9). A new `src/health.ts` calls a server's `healthTool` through the existing `Upstream` and stores the result on the `Route`. `/healthz` shows a failed check as `down` with reason `auth` or `check_failed`. A small LaunchAgent (`scripts/notify.ts`) runs in the owner's login session every 5 minutes. It reads `/healthz` and runs `osascript` for each new failure.

**Tech Stack:** Node.js 24 (type stripping, no build), `@modelcontextprotocol/sdk` 1.32.3, `node:test`, launchd, `osascript`.

**Spec:** `docs/PRD.md`: sections 6.3, 7 (FR-7, FR-8, FR-9), 7.2, 8, 11, 12 (M4).

## Global Constraints

- Medium server: `wkbaran/medium-reader-mcp` commit `e5141b717624b0416748ade1c4fa8fcc247ed654`. Install with `npm ci --ignore-scripts`. Do not replace its HTTP client.
- Allowed tools, exactly: `auth_status`, `get_feed`, `read_post`, `get_recent_posts`, `search_posts`, `list_following`, `list_reading_lists`, `get_list`, `get_reading_history`.
- Every other tool is blocked, including `follow`, `unfollow`, `mute`, `unmute`, `save_to_list`, `remove_from_list`, `clap`, `undo_clap`, `rate_headings` and `interests_evidence`.
- Secrets: only `MEDIUM_SID` and `MEDIUM_UID` come from `.env`. Never read or print `.env`, keys or cookies in code output, logs, tests or docs.
- Health check interval: 6 hours. `/healthz` reports only `ok` or `down` and a reason code, with no tool output.
- Health reason codes: `auth` (the tool says the session is rejected) and `check_failed` (any other failure).
- Logs never hold tool arguments, tool results or article text (PRD 11). The health warning line holds only the server name, the tool name and the reason code.
- The notification shows 1 time for each new failure. A server that recovers and fails again shows a new notification.
- Subagents never run `sudo`, `launchctl` for the system domain, or anything that reads `.env`. They never call the real Medium server.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The vendor copy is missing or not built.** Expect the hub to start, `/email/mcp` to work, and `/healthz` to show `medium` as `down` with reason `unavailable`. The hub must not exit. Covered by the existing upstream backoff; Task 2 adds a `main.test.ts` case with a missing child script.
2. **The health tool is called while the child is down or restarting.** Expect no `check_failed` result from that. The check waits and tries again after `retryMs`. Task 1 test: `startHealthChecks waits while the upstream is not up`.
3. **The health tool output holds account data** (user name, e-mail). Expect it never to reach the log or `/healthz`. Task 1 test: the warning lines and the `/healthz` body do not contain the tool text.
4. **The hub is not reachable from the agent** (the service is stopped or restarting). Expect 1 notification "mcp-hub: unreachable", not 1 every 5 minutes. Task 3 test in `newFailures`.
5. **A short `starting` state after each log rotation** (every rotation restarts the hub). Expect no notification for `starting`. Task 3 test in `newFailures`.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/config.ts` | modify | `healthTool`, `healthAuthError` fields and their validation |
| `src/health.ts` | create | run the health tool, schedule it, store the result |
| `src/app.ts` | modify | `Route.health`; `/healthz` shows a failed check |
| `src/main.ts` | modify | start and stop the health checks |
| `servers.config.ts` | modify | the `medium` entry |
| `scripts/vendor-medium.sh` | create | clone, pin, install and build `medium-reader-mcp` in `vendor/` |
| `scripts/notify.ts` | create | the notification check and its LaunchAgent install |
| `scripts/service.ts` | modify | export `esc` and `isNotLoaded` for reuse (only `esc` is new) |
| `test/fixtures/dummy-server.ts` | modify | a `health` tool with failure flags |
| `test/fixtures/servers.health.config.ts` | create | dummy config with a `healthTool` |
| `test/health.test.ts`, `test/notify.test.ts` | create | tests |
| `test/config.test.ts`, `test/main.test.ts` | modify | tests |
| `.gitignore`, `.env.example`, `package.json` | modify | `vendor/`, Medium variables, `vendor:medium` script |
| `README.md`, `docs/PRD.md`, `docs/runbooks/m4-medium-path.md` | modify / create | docs and the owner runbook |

---

### Task 1: Health check core

**Files:**
- Modify: `src/config.ts`, `src/app.ts`, `test/fixtures/dummy-server.ts`, `test/config.test.ts`
- Create: `src/health.ts`, `test/health.test.ts`

**Interfaces:**
- Consumes: `Upstream` (`state`, `callTool(name, args)`), `UpstreamUnavailableError` from `src/upstream.ts`; `Route`, `createApp` from `src/app.ts`.
- Produces:
  - `ServerConfig.healthTool?: string` and `ServerConfig.healthAuthError?: string` (a RegExp source matched against the text of an `isError` result).
  - `export type HealthReason = "auth" | "check_failed"` in `src/health.ts`.
  - `export const HEALTH_INTERVAL_MS = 6 * 60 * 60 * 1000`.
  - `export async function checkHealth(upstream: Upstream, tool: string, authError?: string): Promise<HealthReason | undefined>`. It returns `undefined` when the check passes. It rethrows `UpstreamUnavailableError`.
  - `export function startHealthChecks(name: string, route: Route, check: { tool: string; authError?: string }, opts?: { intervalMs?: number; retryMs?: number; warn?: (line: string) => void }): () => void`. It returns a stop function.
  - `Route.health?: HealthReason` in `src/app.ts`.

- [ ] **Step 1: Add the `health` tool to the dummy server**

In `test/fixtures/dummy-server.ts`, add `{ name: "health", description: "health stand-in", inputSchema: obj }` to `tools`. Add the case below:

```ts
case "health":
  if (process.argv.includes("--health-auth-fail")) return { ...reply("Authentication required: session rejected for user@example.com"), isError: true };
  if (process.argv.includes("--health-error")) return { ...reply("Error: fetch failed"), isError: true };
  return reply(JSON.stringify({ loggedIn: true, user: "user@example.com" }));
```

- [ ] **Step 2: Write the failing tests**

In `test/config.test.ts`, add:

```ts
test("validateServers: healthAuthError must be a valid pattern and needs healthTool", () => {
  const base = { command: "x", args: [], env: [], allowedTools: ["a"] };
  assert.deepEqual(validateServers({ s: { ...base, healthTool: "a", healthAuthError: "^Auth" } }, {}), []);
  assert.match(validateServers({ s: { ...base, healthTool: "a", healthAuthError: "(" } }, {}).join(), /healthAuthError is not a valid pattern/);
  assert.match(validateServers({ s: { ...base, healthAuthError: "^Auth" } }, {}).join(), /healthAuthError needs healthTool/);
});
```

Create `test/health.test.ts`. Start 1 `Upstream` for each flag (`[]`, `["--health-auth-fail"]`, `["--health-error"]`), with `args: ["test/fixtures/dummy-server.ts", "alpha", ...flags]` and `restartDelaysMs: [50]`. Stop them in `after`. Tests:

```ts
const AUTH = "^Authentication required";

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
test("startHealthChecks: stores the reason, warns 1 line per failed check without tool text, then stops", async () => {
  const route: Route = { upstream: authFail, allowedTools: [] };
  const lines: string[] = [];
  const stop = startHealthChecks("alpha", route, { tool: "health", authError: AUTH }, { intervalMs: 50, retryMs: 10, warn: (l) => lines.push(l) });
  await waitFor(() => lines.length >= 2);
  stop();
  const n = lines.length;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(lines.length, n);
  assert.equal(route.health, "auth");
  assert.equal(lines[0], "[health] alpha: health failed (auth)");
  assert.ok(lines.every((l) => !l.includes("user@example.com") && !l.includes("session rejected")));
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
  assert.equal(route.health, undefined);
  assert.deepEqual(lines, []);
});
test("healthz: an up server with a failed check is down with that reason, without tool text", async () => {
  const routes = new Map<string, Route>([["alpha", { upstream: authFail, allowedTools: [], health: "auth" }], ["beta", { upstream: ok, allowedTools: [] }]]);
  const server = createApp({ routes, keys: [], logCall: () => {} });
  // listen on port 0, fetch /healthz, close
  assert.equal(res.status, 503);
  assert.deepEqual(body, { status: "down", servers: { alpha: { status: "down", reason: "auth" }, beta: { status: "ok" } } });
  assert.ok(!raw.includes("user@example.com"));
});
```

Wait for each upstream with `waitFor(() => u.state === "up")` before the tests that need it.

- [ ] **Step 3: Run the tests and check that they fail**

Run: `node --test test/health.test.ts test/config.test.ts`
Expected: FAIL. `src/health.ts` does not exist, and the config test reports no problems.

- [ ] **Step 4: Implement**

- `src/config.ts`: add the 2 optional fields to `ServerConfig`. In `validateServers`, add `server "<name>": healthAuthError is not a valid pattern` and `server "<name>": healthAuthError needs healthTool`.
- `src/health.ts`:
  - `checkHealth` calls `upstream.callTool(tool, {})`.
  - On `isError`, join the text parts. Return `"auth"` if `authError` is set and `new RegExp(authError)` matches the text, else `"check_failed"`.
  - A thrown `UpstreamUnavailableError` is rethrown. Any other thrown error returns `"check_failed"` (this includes the 60 s SDK request timeout).
- `startHealthChecks` is a timer loop with no overlapping checks:
  - If `route.upstream.state !== "up"` or `checkHealth` throws `UpstreamUnavailableError`, wait `retryMs` (default `5000`) and try again.
  - Otherwise set `route.health` to the result. On a failure, call `warn("[health] <name>: <tool> failed (<reason>)")`.
  - On a pass after a failure, call `warn("[health] <name>: ok")`. Then wait `intervalMs` (default `HEALTH_INTERVAL_MS`).
  - `warn` defaults to `console.error`. The stop function clears the timer, and no check starts after it.
- `src/app.ts`: add `health?: HealthReason` to `Route` (type import from `./health.ts`). In `/healthz`, an `up` server with `r.health` set gets `{ status: "down", reason: r.health }`. Widen the reason type to `"starting" | "unavailable" | HealthReason`.

- [ ] **Step 5: Run all tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all tests pass, including the existing `/healthz` tests. No type errors.

- [ ] **Step 6: Commit**

```bash
git add src/config.ts src/health.ts src/app.ts test/fixtures/dummy-server.ts test/config.test.ts test/health.test.ts
git commit -m "feat: healthTool check with auth reason in /healthz (FR-7)"
```

---

### Task 2: Medium server entry, vendor build and wiring

**Files:**
- Modify: `src/main.ts`, `servers.config.ts`, `.gitignore`, `.env.example`, `package.json`, `test/main.test.ts`
- Create: `scripts/vendor-medium.sh`, `test/fixtures/servers.health.config.ts`

**Interfaces:**
- Consumes: `startHealthChecks`, `ServerConfig.healthTool`, `ServerConfig.healthAuthError` (Task 1).
- Produces: the `medium` path; `npm run vendor:medium`.

- [ ] **Step 1: Write the failing tests**

Create `test/fixtures/servers.health.config.ts`:

```ts
import type { ServersConfig } from "../../src/config.ts";

// alpha's health tool reports a rejected session; beta's child script does not exist.
export default {
  alpha: {
    command: process.execPath,
    args: ["test/fixtures/dummy-server.ts", "alpha", "--health-auth-fail"],
    env: [],
    allowedTools: ["echo"],
    healthTool: "health",
    healthAuthError: "^Authentication required",
  },
  beta: { command: process.execPath, args: ["test/fixtures/missing-server.ts"], env: [], allowedTools: ["echo"] },
} satisfies ServersConfig;
```

In `test/main.test.ts`, add:

```ts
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
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test test/main.test.ts`
Expected: FAIL with `waitFor timed out`. No health check runs yet.

- [ ] **Step 3: Implement**

- `src/main.ts`: after you make each route, if `config.healthTool` is set, call `startHealthChecks(name, route, { tool: config.healthTool, authError: config.healthAuthError })` and keep the stop function. In `shutdown`, call all the stop functions before `upstreams` stop.
- `scripts/vendor-medium.sh` (`set -euo pipefail`, run from the repo root):
  - `COMMIT=e5141b717624b0416748ade1c4fa8fcc247ed654`, `DIR=vendor/medium-reader-mcp`.
  - Clone `https://github.com/wkbaran/medium-reader-mcp.git` into `$DIR` if `$DIR/.git` does not exist.
  - `git -C "$DIR" fetch --quiet origin`, then `git -C "$DIR" checkout --quiet --detach "$COMMIT"`.
  - `(cd "$DIR" && npm ci --ignore-scripts --no-audit --no-fund && npm run build)`.
  - Check that `git -C "$DIR" rev-parse HEAD` equals `$COMMIT` and that `$DIR/dist/cli.js` exists. Print `medium-reader-mcp <COMMIT> built`.
- `package.json`: add `"vendor:medium": "bash scripts/vendor-medium.sh"`. `.gitignore`: add `vendor/`.
- `servers.config.ts`: add the entry below. Import `homedir` from `node:os`.

```ts
// medium-reader-mcp, read-only, pinned build in vendor/ (npm run vendor:medium). PRD 7.2.
medium: {
  command: process.execPath,
  args: [fileURLToPath(new URL("vendor/medium-reader-mcp/dist/cli.js", import.meta.url))],
  env: ["MEDIUM_SID", "MEDIUM_UID"],
  fixedEnv: {
    MEDIUM_READER_HOME: join(homedir(), "mcp-hub-data/medium-reader"),
    MEDIUM_READER_RATE: "30/min",
    MEDIUM_READER_CLASSIFIER: "off",
  },
  allowedTools: ["auth_status", "get_feed", "read_post", "get_recent_posts", "search_posts", "list_following", "list_reading_lists", "get_list", "get_reading_history"],
  healthTool: "auth_status",
  healthAuthError: "^Authentication required", // medium-reader-mcp prefixes AuthError results with this
},
```

  `MEDIUM_READER_DIGEST_DIR` stays unset, so the server registers no digest tools. `MEDIUM_COOKIE` is not passed.
- `.env.example`: keep `MEDIUM_SID` and `MEDIUM_UID`. Remove `MEDIUM_READER_HOME`, `MEDIUM_READER_RATE` and `MEDIUM_READER_CLASSIFIER`. Add 1 comment line: they are fixed in `servers.config.ts` (`node --env-file` does not expand `~`).

- [ ] **Step 4: Build the vendor copy and check the real config without secrets**

Run: `npm run vendor:medium`
Expected: last line `medium-reader-mcp e5141b717624b0416748ade1c4fa8fcc247ed654 built`. An `EBADENGINE` warning for Node 26 is expected (PRD 7.2).

Run: `node -e 'import("./servers.config.ts").then(m => console.log(Object.keys(m.default).join(","), m.default.medium.allowedTools.length))'`
Expected: `email,medium 9`.

- [ ] **Step 5: Run all tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/main.ts servers.config.ts scripts/vendor-medium.sh package.json .gitignore .env.example test/fixtures/servers.health.config.ts test/main.test.ts
git commit -m "feat: medium path with pinned vendor build and auth_status health check"
```

---

### Task 3: Notification LaunchAgent (FR-8)

**Files:**
- Create: `scripts/notify.ts`, `test/notify.test.ts`
- Modify: `scripts/service.ts` (export `esc`)

**Interfaces:**
- Consumes: `esc`, `isNotLoaded` from `scripts/service.ts`; `NAME_RE` from `src/config.ts`; the `/healthz` body `{ status, servers: { [name]: { status, reason? } } }`.
- Produces:
  - `export type Failures = Record<string, string>` (server name to reason).
  - `export function failuresFrom(body: unknown): Failures`: down servers, except reason `starting`. Names must match `NAME_RE` and reasons must match `/^[a-z_]+$/`. Other entries are dropped.
  - `export function newFailures(prev: Failures, now: Failures): string[]`: messages `"<name>: <reason>"` for each entry in `now` whose name and reason pair is not in `prev`.
  - `export function agentPlistXml(o: { home: string; repo: string; node: string }): string`.
  - CLI: `node scripts/notify.ts` (1 check), `node scripts/notify.ts install`, `node scripts/notify.ts uninstall`.

- [ ] **Step 1: Write the failing tests**

```ts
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
  // write to a temp file and run plutil -lint, as in service.test.ts
});
```

- [ ] **Step 2: Run the tests and check that they fail**

Run: `node --test test/notify.test.ts`
Expected: FAIL. `scripts/notify.ts` does not exist.

- [ ] **Step 3: Implement `scripts/notify.ts`**

- Constants: `LABEL = "com.kovalchuk.mcp-hub-notify"`, `URL = "http://127.0.0.1:8787/healthz"`, state file `~/Library/Application Support/mcp-hub/notify-state.json`. The agent plist runs the check with `RunAtLoad` and `StartInterval` 300. Its `StandardOutPath` and `StandardErrorPath` are `~/Library/Logs/mcp-hub/notify.log`. It has `WorkingDirectory` set to the repo, and no `UserName` (it is a LaunchAgent).
- 1 check (no argument):
  - `fetch(URL, { signal: AbortSignal.timeout(5000) })`. On a network error, `now = { "mcp-hub": "unreachable" }`. Otherwise `now = failuresFrom(await res.json())`, because a 503 still has a JSON body.
  - Read `prev` from the state file (`{}` if the file is missing or not valid JSON).
  - For each message in `newFailures(prev, now)`, run `execFileSync("osascript", ["-e", \`display notification "${msg}" with title "mcp-hub"\`])` and print 1 line `notified: <msg>`. The message is safe in the AppleScript string, because `failuresFrom` allows only `[a-z0-9-]` names and `[a-z_]` reasons.
  - Write `now` to the state file (make the folder if needed).
- `install`: refuse to run as root (`process.getuid() === 0`, print `run without sudo` and exit 1).
  - Write the plist to `~/Library/LaunchAgents/com.kovalchuk.mcp-hub-notify.plist`, through a temp file checked with `plutil -lint`.
  - Run `launchctl bootout gui/<uid>/<LABEL>`, and ignore only `isNotLoaded`. Then run `launchctl bootstrap gui/<uid> <plist>`.
  - Print `installed; check: tail ~/Library/Logs/mcp-hub/notify.log`.
- `uninstall`: refuse root. Bootout, the same way as `install`. Remove the plist and the state file. Print `uninstalled`.

In `scripts/service.ts`, change `const esc` to `export const esc`.

- [ ] **Step 4: Run all tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add scripts/notify.ts scripts/service.ts test/notify.test.ts
git commit -m "feat: notification LaunchAgent for new /healthz failures (FR-8)"
```

---

### Task 4: Docs and the M4 runbook

**Files:**
- Modify: `README.md`, `docs/PRD.md`
- Create: `docs/runbooks/m4-medium-path.md`

- [ ] **Step 1: Update `README.md`**

- Path table: `/medium/mcp` row with `medium-reader-mcp` (commit `e5141b7`, built in `vendor/`), "read-only, 9 tools".
- Requirements: add `git`. Add 1 setup step: `npm run vendor:medium` (run it again only when the pinned commit changes).
- `.env` section: Medium cookies `MEDIUM_SID` and `MEDIUM_UID` from a logged-in medium.com browser session. They last about 1 year.
- New section "Health checks and notifications":
  - The `auth_status` check runs at start and every 6 hours.
  - The `/healthz` reasons: `starting`, `unavailable`, `auth`, `check_failed`.
  - Install the notification agent with `node scripts/notify.ts install` (no `sudo`), and remove it with `uninstall`. Its log is `~/Library/Logs/mcp-hub/notify.log`.
  - The first notification can ask to allow notifications for Script Editor.
  - After you put new cookies in `.env`, restart the service.
- Restart command: `sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub`.
- "Data on disk": `~/mcp-hub-data/medium-reader/` (`MEDIUM_READER_HOME`). With cookies in env, the server normally writes nothing there.
- More documents: link the M4 runbook.

- [ ] **Step 2: Update `docs/PRD.md`**

- 6.3 example: `args` with `vendor/medium-reader-mcp/dist/cli.js`, plus `healthAuthError`.
- FR-7: list the reason codes `starting`, `unavailable`, `auth`, `check_failed`.
- 7.2: add 1 note: `MEDIUM_READER_HOME`, `MEDIUM_READER_RATE=30/min` and `MEDIUM_READER_CLASSIFIER=off` are fixed in `servers.config.ts`.

- [ ] **Step 3: Write `docs/runbooks/m4-medium-path.md`**

Use the same form as `m3-email-path.md`: a title, 1 line on what it proves, "who runs it", "never put a key, a cookie or article text in this file", the steps, then an empty Results table.

1. (builder) `npm run vendor:medium`, then `npm test`. Expect the `built` line and all tests pass.
2. (owner) Check that `.env` has `MEDIUM_SID` and `MEDIUM_UID` (from M2). If you lost the `claude-medium` key, run `npm run keys -- remove claude-medium`, then `npm run keys -- add claude-medium medium`.
3. (owner) Restart the service: `sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub`.
4. (builder) `curl -s http://127.0.0.1:8787/healthz`. Expect `medium` `ok` within 1 minute. Then `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/medium/mcp` prints `401`.
5. (owner) Run `MCP_HUB_KEY=<claude-medium key> npm run smoke -- https://mcp.kovalchuk.win medium`. Expect `medium: ok (9 tools)`.
6. (owner) In Claude, add a connector `https://mcp.kovalchuk.win/medium/mcp` with the header `authorization` = `Bearer <claude-medium key>`.
7. (owner) In a new chat, ask Claude to find a member-only post in the feed and read it in full. Expect the full text, not a preview (Section 7.2 acceptance).
8. (owner) Ask Claude to clap the post, follow its author, and save it to a reading list. Expect a refusal each time. The tools are not listed.
9. (builder) Check the call log lines for steps 7 and 8. They show only `time, path, tool, key, ms, result`, with results `ok` or `blocked`.
10. (owner) Run `node scripts/notify.ts install`. Expect `installed`.
11. (owner) Save the real `MEDIUM_SID` value somewhere safe. Set `MEDIUM_SID=bad` in `.env`. Restart the service (step 3).
12. (builder) Within 1 minute, `/healthz` shows `"medium":{"status":"down","reason":"auth"}`. The hub log has 1 line `[health] medium: auth_status failed (auth)`.
13. (owner) Run `launchctl kickstart gui/$(id -u)/com.kovalchuk.mcp-hub-notify` 2 times. Confirm that 1 macOS notification "medium: auth" appeared, not 2. The builder checks that `notify.log` has exactly 1 line `notified: medium: auth`.
14. (owner) Put the real `MEDIUM_SID` back and restart. The builder checks that `/healthz` shows `medium` `ok`.

- [ ] **Step 4: Check the docs**

Run: `grep -n "medium" README.md | head -20; ls docs/runbooks`
Expected: the new rows and sections, and `m4-medium-path.md` in the list.

- [ ] **Step 5: Commit**

```bash
git add README.md docs/PRD.md docs/runbooks/m4-medium-path.md
git commit -m "docs: M4 medium path, health checks and runbook"
```

---

## After the tasks

The owner and the builder run `docs/runbooks/m4-medium-path.md` after the merge into master. M4 is done when steps 4 to 14 pass.
