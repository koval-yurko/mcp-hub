# M6 Extension Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove FR-9. Add a third stdio MCP server at `/time/mcp` with only a config entry and a restart, and change no proxy code.

**Architecture:** 1 new entry in `servers.config.ts` runs the official `mcp-server-time` through `uvx`, the same way the email server runs. The entry pins the version, sets the local time zone, and allows 2 of its 3 tools. The blocked third tool shows that the allowlist works for a server added by config only. Nothing in `src/` changes. The owner runbook checks the live path, and `git diff` shows that `src/` did not change.

**Tech Stack:** `uvx`, `mcp-server-time` 2026.12.18 (Python, official MCP reference server), the existing hub.

**Spec:** `docs/PRD.md`: FR-4, FR-9, section 12 (M6: "FR-9 passes with a third server. The builder picks the server.").

## Global Constraints

- FR-9: "Adding a stdio MCP server needs only a config entry, its secrets in `.env`, and an app restart. No new proxy code."
- Server: `mcp-server-time==2026.12.18`, run with `uvx`. Arguments: `--local-timezone Europe/Kyiv`. Transport: stdio (the default).
- Path name: `time`.
- Allowed tools, exactly: `get_current_time`, `convert_time`. Blocked: `get_time_ago` and any other tool.
- The server needs no secrets, so `env` is `[]` and `.env` does not change. The email and medium entries already prove the secrets path of FR-9.
- No file in `src/` changes. The check: `git diff --stat f5e7ce0 -- src/` prints nothing (`f5e7ce0` is the M4 merge).
- Subagents never run `sudo` or `launchctl` and never read `.env`.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The first start downloads the package.** Under launchd, `uvx` must find `uv` on `PATH` (`/opt/homebrew/bin` is in the service plist) and must reach PyPI. Expect `/healthz` to show `time` as `starting` for a few seconds, then `ok`. Runbook step 4 checks it.
2. **No network at hub start.** Expect `time` to be `down` with reason `unavailable` and to recover by backoff. The other paths keep working. The existing FR-6 tests cover this; no new test.
3. **A client calls the blocked `get_time_ago`.** Expect an MCP error and a `blocked` log line, with no call reaching the child. The existing FR-4 tests cover this; runbook step 7 checks it live.
4. **The default time zone of the service.** Under launchd, the zone of the process can differ from the owner's zone. `--local-timezone Europe/Kyiv` fixes it. Runbook step 6 checks the answer.
5. **A key without `time` in its paths.** Expect `403`. The existing FR-2 tests cover this; no new test.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `servers.config.ts` | modify | the `time` entry |
| `README.md` | modify | path table row; "Add a server" points to the `time` entry as the smallest example |
| `docs/PRD.md` | modify | FR-9 and M6: name the server |
| `docs/runbooks/m6-extension-test.md` | create | the owner runbook |

---

### Task 1: Add the `time` server by config only, with docs and the runbook

**Files:**
- Modify: `servers.config.ts`, `README.md`, `docs/PRD.md`
- Create: `docs/runbooks/m6-extension-test.md`

**Interfaces:**
- Consumes: `ServerConfig` from `src/config.ts` (`command`, `args`, `env`, `allowedTools`). No other field is needed.
- Produces: the path `/time/mcp`.

- [ ] **Step 1: Check the server before the change**

Run: `uvx mcp-server-time==2026.12.18 --help`
Expected: the help text lists `--local-timezone`.

- [ ] **Step 2: Add the entry to `servers.config.ts`**

Add after `medium`:

```ts
// mcp-server-time (official MCP reference server), added by config only to prove FR-9 (PRD M6).
time: {
  command: "uvx",
  args: ["mcp-server-time==2026.12.18", "--local-timezone", "Europe/Kyiv"],
  env: [],
  allowedTools: ["get_current_time", "convert_time"], // get_time_ago stays blocked: proves FR-4 on a config-only server
},
```

- [ ] **Step 3: Check the config loads and the server answers through the hub's own `Upstream`**

Run:

```bash
node -e '
const { Upstream } = await import("./src/upstream.ts");
const cfg = (await import("./servers.config.ts")).default.time;
const u = new Upstream("time", cfg); u.start();
while (u.state !== "up") await new Promise(r => setTimeout(r, 200));
console.log((await u.listTools()).map(t => t.name).join(","));
const r = await u.callTool("get_current_time", { timezone: "Europe/Kyiv" });
console.log(r.isError ? "error" : JSON.parse(r.content[0].text).timezone);
await u.stop();'
```

Expected: `get_current_time,convert_time,get_time_ago` (the child lists all 3; the hub filters them), then `Europe/Kyiv`.

- [ ] **Step 4: Run the tests, the typecheck and the FR-9 check**

Run: `npm test && npm run typecheck && git diff --stat f5e7ce0 -- src/ && echo "src unchanged"`
Expected: all tests pass, no type errors, and only the line `src unchanged` after the typecheck.

- [ ] **Step 5: Update `README.md`**

- Path table: add `| /time/mcp | mcp-server-time 2026.12.18 (official reference server) | read-only, 2 tools; added by config only (M6) |`.
- "Add a server": add 1 line after step 4: "The `time` entry in `servers.config.ts` is the smallest example: no secrets, 4 fields."
- More documents: link `docs/runbooks/m6-extension-test.md`.

- [ ] **Step 6: Update `docs/PRD.md`**

- Section 12, M6 row: add "Server: `mcp-server-time` 2026.12.18 at `/time/mcp`."
- Section 17 ("Left to the builder"), the line "The third server for M6.": replace it with "The third server for M6: `mcp-server-time` (decided 2026-12-19)."

- [ ] **Step 7: Write `docs/runbooks/m6-extension-test.md`**

Use the same form as `docs/runbooks/m4-medium-path.md`: a title, 1 line on what it proves, who runs each step, "never put a key in this file", the steps, then an empty Results table with 1 row for each step.

1. (builder) Run `git diff --stat f5e7ce0 -- src/`. Expect no output: no proxy code changed (FR-9).
2. (owner) Run `npm run keys -- add claude-time time`. Keep the printed key for steps 5 and 6. `.env` gets no other change.
3. (owner) Restart the service: `sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub`.
4. (builder) Run `curl -s http://127.0.0.1:8787/healthz`. Expect `time` `ok` within 1 minute. The hub log shows `paths: /email/mcp, /medium/mcp, /time/mcp`. Then `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/time/mcp` prints `401`.
5. (owner) Run `MCP_HUB_KEY=<claude-time key> npm run smoke -- https://mcp.kovalchuk.win time`. Expect `time: ok (2 tools)`.
6. (owner) Optional: in Claude, add a connector `https://mcp.kovalchuk.win/time/mcp` with the header `authorization` = `Bearer <claude-time key>`. Ask: "What time is it in Kyiv, and what is 09:00 Kyiv time in New York?" Expect the correct current Kyiv time and a converted time.
7. (owner) Ask Claude: "How long ago was 3 days and 2 hours before now, using the time tools?" Expect that Claude has no `get_time_ago` tool and works without it, or refuses.
8. (builder) Check the call log lines for `"path":"time"`. They show only `time, path, tool, key, ms, result`, with results `ok` (or `blocked` if a client called `get_time_ago`).

- [ ] **Step 8: Check the docs**

Run: `grep -n "time/mcp\|m6-extension" README.md docs/PRD.md; ls docs/runbooks`
Expected: the new path row, the runbook link, the PRD M6 line, and `m6-extension-test.md` in the list.

- [ ] **Step 9: Commit**

```bash
git add servers.config.ts README.md docs/PRD.md docs/runbooks/m6-extension-test.md
git commit -m "feat: M6 third server (mcp-server-time) by config only (FR-9)"
```

---

## After the task

The owner and the builder run `docs/runbooks/m6-extension-test.md` after the merge. M6 is done when steps 1 to 5, 7 and 8 pass. Step 6 is optional.
