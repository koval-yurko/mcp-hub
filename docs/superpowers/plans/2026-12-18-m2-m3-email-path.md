# M2 (email check) and M3 (email path) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve the owner's ukr.net mailbox read-only at `https://mcp.kovalchuk.win/email/mcp`, after hardening the proxy (call log, stderr filter, tool-list paging, fixed env, forced arguments).

**Architecture:** The M1 app stays as it is. `ServerConfig` gets 3 optional fields: `fixedEnv` (committed safety env that always wins over `.env`), `forceArgs` (argument values the app sets on every call), and `stderrKeep` (only matching child stderr lines are forwarded). The proxy writes 1 JSON log line per tool call. `Upstream.listTools()` follows `nextCursor` across pages. Then `mcp-email-server` 1.20.4 runs as the `email` entry, checked first with a local script (M2), then through the tunnel and Claude (M3).

**Tech Stack:** Node.js 24 (type stripping), `@modelcontextprotocol/sdk` 1.32.3, `node:test`, `uvx` running `mcp-email-server@1.20.4`.

**Spec:** [docs/PRD.md](../../PRD.md) sections 7.1 (EM-1 to EM-4), 10, 11, 12 (M2, M3). Builds on [M1 plan](2026-12-18-m1-connection-proof.md).

## Global Constraints

- Never log keys, tool arguments, tool results, message bodies or attachment content (PRD 11).
- A child gets only the env vars named in its config entry, plus the SDK's safe defaults (FR-5). `fixedEnv` values are part of the config entry.
- Safety settings for the email server live in `servers.config.ts` (`fixedEnv`, `forceArgs`, `allowedTools`), never in `.env`.
- `mcp-email-server` version is pinned: `uvx mcp-email-server@1.20.4 stdio`.
- Email allowlist, exactly: `list_available_accounts`, `list_mailboxes`, `list_email_tags`, `list_emails_metadata`, `get_emails_content`, `get_attachment_content`. Every other tool is blocked, including `download_attachment` and `email_command`.
- Email `fixedEnv`, exactly: `MCP_EMAIL_SERVER_ALLOWED_MUTATIONS=""`, `MCP_EMAIL_SERVER_ENABLE_ATTACHMENT_CONTENT="true"`, `MCP_EMAIL_SERVER_ENABLE_ATTACHMENT_DOWNLOAD="false"`, `MCP_EMAIL_SERVER_ALLOW_PROTOCOL_COMMANDS="false"`, `MCP_EMAIL_SERVER_LOG_LEVEL="WARNING"`, `MCP_EMAIL_SERVER_CONFIG_PATH=<home>/mcp-hub-data/mcp-email-server/config.toml`.
- Email `forceArgs`, exactly: `{ get_emails_content: { mark_as_read: false } }`.
- Email `.env` names passed to the child, exactly: `MCP_EMAIL_SERVER_ACCOUNT_NAME`, `MCP_EMAIL_SERVER_FULL_NAME`, `MCP_EMAIL_SERVER_EMAIL_ADDRESS`, `MCP_EMAIL_SERVER_USER_NAME`, `MCP_EMAIL_SERVER_PASSWORD`, `MCP_EMAIL_SERVER_IMAP_HOST`, `MCP_EMAIL_SERVER_IMAP_PORT`, `MCP_EMAIL_SERVER_IMAP_SSL`.
- Never read or print `.env` or `~/mcp-hub-keys.txt`. Steps that touch the real mailbox are marked (owner) or need the owner's go-ahead.

Why these values (from the 1.20.4 source): an **unset** `ALLOWED_MUTATIONS` means all mutations (`draft, organize, delete, send, append`); only a set, empty value means none. Message bodies are fetched with `BODY.PEEK[]`, and `mark_as_read` defaults to `false`. `download_attachment` writes to `~/Downloads` or any `save_path`; `get_attachment_content` returns the attachment to the client and writes nothing.

## Review Focus

1. `.env` sets `MCP_EMAIL_SERVER_ALLOWED_MUTATIONS=send` (or omits it): the child must still get the empty value. Test in Task 1 (`fixedEnv wins over source env`).
2. A caller sends `mark_as_read: true`: the child must receive `false`. Test in Task 2 (`forceArgs override caller args`).
3. A child returns the same `nextCursor` forever: `listTools` must stop with an error, not loop. Test in Task 3 (`paging stops after 20 pages`).
4. A child prints a very long or content-like stderr line: only lines matching `stderrKeep` pass, cut to 300 characters. Test in Task 3.
5. A tool call that throws in the child: the call log says `error` and holds no argument text. Test in Task 2 (`log line has no argument values`).

---

## File Structure

| File | Change |
|---|---|
| `src/config.ts` | `ServerConfig` gets `fixedEnv?`, `forceArgs?`, `stderrKeep?` |
| `src/upstream.ts` | `childEnv` merges `fixedEnv`; `listTools` pages; stderr filter |
| `src/proxy.ts` | applies `forceArgs`; emits a call log entry |
| `src/app.ts` | passes `keyName` and `logCall` to the proxy |
| `src/main.ts` | `logCall` writes JSON lines to stdout |
| `test/fixtures/dummy-server.ts` | `args` tool, `--paged` and `--noisy` flags |
| `servers.config.ts` | `email` entry replaces `alpha` and `beta` |
| `scripts/smoke.ts` | path list as arguments |
| `scripts/email-check.ts` | M2/M3 read-only check of the real mailbox |
| `.env.example` | drop the email policy and sandbox lines |
| `docs/PRD.md`, `docs/runbooks/m3-email-path.md` | EM-2, EM-4 text; M3 owner steps |

---

### Task 1: Config fields and fixed env

**Files:**
- Modify: `src/config.ts`, `src/upstream.ts` (`childEnv` only)
- Test: `test/config.test.ts`, `test/upstream.test.ts`

**Interfaces:**
- Produces: `interface ServerConfig { command; args; env; allowedTools; cwd?; fixedEnv?: Record<string, string>; forceArgs?: Record<string, Record<string, unknown>>; stderrKeep?: string /* RegExp source */ }`. `childEnv(config, source)` returns the named `source` vars, then `fixedEnv` on top.

- [ ] **Step 1: Write the failing tests**

```ts
// test/upstream.test.ts
test("fixedEnv wins over source env and allows empty values", () => {
  const cfg = { command: "x", args: [], env: ["A", "MUTATIONS"], allowedTools: ["t"],
    fixedEnv: { MUTATIONS: "", LEVEL: "WARNING" } };
  assert.deepEqual(childEnv(cfg, { A: "1", MUTATIONS: "send", OTHER: "2" }),
    { A: "1", MUTATIONS: "", LEVEL: "WARNING" });
});
test("child process receives an empty fixedEnv value", async () => {
  // Upstream on the dummy server with fixedEnv { EMPTY_ONE: "" }; env_keys includes "EMPTY_ONE"
});
// test/config.test.ts
test("validateServers does not require fixedEnv names in env and rejects a bad stderrKeep", () => {
  const ok = { command: "node", args: [], env: [], allowedTools: ["echo"], fixedEnv: { X: "" } };
  assert.deepEqual(validateServers({ alpha: ok }, {}), []);
  assert.match(validateServers({ alpha: { ...ok, stderrKeep: "(" } }, {})[0], /stderrKeep/);
});
```

- [ ] **Step 2: Run tests.** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the fields. `childEnv`: named vars from `source` (skip undefined), then `Object.assign` with `fixedEnv`. `validateServers`: try `new RegExp(stderrKeep)`; message `server "<name>": stderrKeep is not a valid pattern`. Names in `fixedEnv` are not checked against `env`.
- [ ] **Step 4: Run tests.** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: fixedEnv, forceArgs and stderrKeep in server config"`

---

### Task 2: Forced arguments and the call log

**Files:**
- Modify: `src/proxy.ts`, `src/app.ts`, `src/main.ts`, `test/fixtures/dummy-server.ts` (add tool `args`: returns its arguments as JSON), `test/helpers.ts` (`startTestHub` accepts `logCall` and per-route `forceArgs`)
- Test: `test/app.test.ts`

**Interfaces:**
- Produces:
  - `interface CallLogEntry { time: string /* ISO */; path: string; tool: string; key: string; ms: number; result: "ok" | "error" | "blocked" | "unavailable" }`
  - `createProxyServer(name: string, upstream: Upstream, allowedTools: string[], opts: { keyName: string; forceArgs?: Record<string, Record<string, unknown>>; logCall: (e: CallLogEntry) => void }): Server`
  - `Route` gets `forceArgs?`. `createApp(opts: { routes; keys; logCall?: (e: CallLogEntry) => void })`; default `logCall` writes `JSON.stringify(e)` + newline to stdout.
- `result`: `blocked` for a tool not on the allowlist; `unavailable` for `UpstreamUnavailableError`; `error` when the upstream throws or returns `isError: true`; else `ok`.

- [ ] **Step 1: Write the failing tests**

```ts
test("forceArgs override caller args", async () => {
  // route alpha with forceArgs { args: { mark_as_read: false } }, allowlist includes "args"
  // callTool("args", { mark_as_read: true, x: 1 }) -> JSON.parse(text) deep-equals { mark_as_read: false, x: 1 }
});
test("one log line per call with key name, no argument values", async () => {
  // logCall collects entries; call echo { text: "SECRET-TEXT-123" } with the alphaOnly key
  // entries.length === 1; entry.path === "alpha", tool === "echo", key === "alpha-only", result === "ok"
  // typeof entry.ms === "number"; JSON.stringify(entries) does not include "SECRET-TEXT-123"
});
test("blocked, unavailable and error calls are logged with their result", async () => {
  // write_thing -> "blocked"; crash then echo while down -> "unavailable"
});
test("tools/list is not logged", async () => { /* listTools only -> entries.length === 0 */ });
```

The key name for `alphaOnly` in `startTestHub` is `alpha-only`; for `all` it is `all`.

- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `tools/call`: allowlist check (log `blocked`), then `{ ...args, ...forceArgs[tool] }`, then the upstream call; time it with `performance.now()`; log in a `finally`. `createApp` passes `auth.keyName`.
- [ ] **Step 4: Run tests.** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: forced tool arguments and per-call log line"`

---

### Task 3: Tool-list paging and stderr filter

**Files:**
- Modify: `src/upstream.ts`, `test/fixtures/dummy-server.ts` (flags: `--paged` splits `tools/list` into 2 pages with `nextCursor: "p2"`; `--loop-cursor` always returns `nextCursor: "again"`; `--noisy` writes to stderr on start: 1 line `WARNING keep me`, 1 line `INFO secret subject line`, 1 line `ERROR ` + 1000 × `x`)
- Test: `test/upstream.test.ts`

**Interfaces:**
- `Upstream.listTools(): Promise<Tool[]>` returns all pages (unchanged signature). It throws `Error("server <name>: tools/list paging did not end")` after 20 pages.
- Stderr: when `stderrKeep` is set, only lines matching it are forwarded. Every forwarded line is cut to 300 characters. The prefix stays `[<name>] `.
- `Upstream` gets an optional `opts.stderrWrite?: (line: string) => void` (default: write to `process.stderr`) so tests can collect lines.

- [ ] **Step 1: Write the failing tests**

```ts
test("listTools follows nextCursor", async () => {
  // dummy --paged: names include every tool from both pages (echo ... write_thing, 6 tools incl. args)
});
test("paging stops after 20 pages", async () => {
  // dummy --loop-cursor: listTools rejects with /paging did not end/
});
test("stderrKeep forwards only matching lines, cut to 300 chars", async () => {
  // stderrKeep "WARNING|ERROR", --noisy: collected lines include "[alpha] WARNING keep me",
  // none includes "secret subject", the ERROR line length <= 300 + "[alpha] ".length
});
test("without stderrKeep all lines are forwarded", async () => { /* 3 lines */ });
```

- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** the loop in `listTools` and the filter in the stderr line handler.
- [ ] **Step 4: Run tests.** `npm test && npm run typecheck` (full suite 2 times). Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: page through tools/list and filter child stderr"`

---

### Task 4: Email server entry and the M2 check

**Files:**
- Modify: `servers.config.ts`, `scripts/smoke.ts`, `.env.example`, `test/main.test.ts` (if it depends on `alpha`/`beta` in `servers.config.ts`, make it use its own config: add an optional `MCP_HUB_SERVERS_CONFIG` env var read by `main.ts`, default `../servers.config.ts`)
- Create: `scripts/email-check.ts`

**Interfaces:**
- `servers.config.ts` exports only `email`:
  - `command: "uvx"`, `args: ["mcp-email-server@1.20.4", "stdio"]`
  - `env`, `fixedEnv`, `forceArgs`, `allowedTools` from Global Constraints
  - `stderrKeep: "WARNING|ERROR|CRITICAL"`
  - `fixedEnv.MCP_EMAIL_SERVER_CONFIG_PATH` built with `join(homedir(), "mcp-hub-data/mcp-email-server/config.toml")`
- `npm run smoke -- <baseUrl> [path ...]`: default paths `alpha beta`. Per path: list tools; call `echo` only if it exists. Prints `<path>: ok (N tools)`.
- `node --env-file=.env scripts/email-check.ts`: starts an `Upstream` from the `email` entry (no HTTP). It prints only counts, IDs and flags, never subjects, senders or bodies:
  1. `tools: N` and fails if any allowlisted tool is missing from the server.
  2. `list_emails_metadata` with `seen: false`, `page_size: 5` → `unread before: K`. Fails if K is 0 ("send yourself a test mail first").
  3. `get_emails_content` for the first unread `email_id` (with `mark_as_read: true` passed on purpose, to prove `forceArgs`) → `read: ok, body chars: L`.
  4. `list_emails_metadata` with `seen: false` again → `unread after: K2`, and `still unread: yes|no` for that `email_id`. Exit 1 on `no`.
  5. `get_attachment_content` only if the message has an attachment → `attachment: ok, bytes: B`; else `attachment: none`.
  6. A direct `callTool("mark_emails_as_read")` on the upstream must fail with a mutation error → `mutation blocked: yes`. Exit 1 if it succeeds.

- [ ] **Step 1: Update `servers.config.ts`, `scripts/smoke.ts`, `.env.example`** (remove `MCP_EMAIL_SERVER_ALLOWED_MUTATIONS`, `MCP_EMAIL_SERVER_REPORT_BLOCKED_MUTATIONS`, `MCP_EMAIL_SERVER_ENABLE_ATTACHMENT_DOWNLOAD` and the 4 `ATTACHMENTS_*` lines; add a comment that email safety settings live in `servers.config.ts`).
- [ ] **Step 2: Run the existing suite.** `npm test && npm run typecheck`. Expected: PASS (fix `test/main.test.ts` as above if it broke).
- [ ] **Step 3: Write `scripts/email-check.ts`.**
- [ ] **Step 4 (owner go-ahead): run M2.** Ask the owner to confirm at least 1 unread message is in INBOX. Then run `node --env-file=.env scripts/email-check.ts`. Expected: steps 1-6 print ok, `still unread: yes`, `mutation blocked: yes`. Record the printed lines (they hold no content) in the commit message body.
- [ ] **Step 5: Commit.** `git commit -m "feat: email server entry and read-only mailbox check (M2)"`

Step 6 of the script matters even with the app allowlist: it proves the server itself refuses writes, in case a later config error opens the allowlist.

---

### Task 5: Docs and the M3 runbook

**Files:**
- Modify: `docs/PRD.md` (7.1: EM-2 names the 6 allowed tools; EM-4 becomes "attachments only through `get_attachment_content`, nothing is written to disk; `download_attachment` is blocked [Owner]"; acceptance item 3 becomes "read 1 attachment through `get_attachment_content`"; add the `ALLOWED_MUTATIONS` unset-means-all finding under EM-1; section 13 item 4 becomes "No attachment is written to the Mac's disk"; risk row "A harmful attachment lands on the Mac" is removed)
- Create: `docs/runbooks/m3-email-path.md`

- [ ] **Step 1: Edit `docs/PRD.md`** as listed.
- [ ] **Step 2: Write `docs/runbooks/m3-email-path.md`**, each step marked (owner) or (builder), in short plain sentences:
  1. (owner) In `.env`, change the paths of the `claude` key entry from `alpha,beta` to `email`. The key itself does not change. Do the same for `agent-smoke` if you want the smoke test on email.
  2. (builder) `npm start`. Expect `paths: /email/mcp`.
  3. (builder) Outside check: `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/email/mcp` prints `401`.
  4. (builder) `MCP_HUB_KEY=<agent-smoke key> npm run smoke -- https://mcp.kovalchuk.win email` prints `email: ok (6 tools)`.
  5. (owner) In Claude, remove the `alpha` and `beta` connectors. Add `https://mcp.kovalchuk.win/email/mcp` with the same static header.
  6. (owner) In a new chat: ask Claude to list the 3 newest unread emails and read 1. Then check in the ukr.net web UI that it is still unread and nothing moved.
  7. (owner) Ask Claude to mark it as read, delete it, and send an email. Expect a refusal each time (the tools are not even listed).
  8. (owner) Ask Claude to read an attachment of a message that has one. Expect the content in the chat.
  9. (builder) Check the call log lines for steps 6-8: tool names and `ok`/`blocked` only, no subjects or text.
  - End with `## Results`: "Not run yet. Record date and pass/fail per step (never keys or mail content)."
- [ ] **Step 3: Commit.** `git commit -m "docs: email allowlist, attachment decision and M3 runbook"`

---

## M2 and M3 done when

- `npm test` and `npm run typecheck` pass (Review Focus 1-5 included).
- M2: `scripts/email-check.ts` prints `still unread: yes` and `mutation blocked: yes` on the real mailbox.
- M3: runbook steps 3-9 pass.
