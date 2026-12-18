# M5 Operations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** mcp-hub runs as a LaunchDaemon that starts at boot without a login, logs to a rotated file, reports health at `/healthz`, keeps no mail cache across reboots, and passes the restart test.

**Architecture:** The app gets `GET /healthz` (no key) and an optional pid file. A Node script `scripts/service.ts` renders the LaunchDaemon plist and a `newsyslog` rule from the real paths, and installs or removes them with `launchctl`. Log rotation uses macOS `newsyslog`: after rotation it sends `SIGTERM` to the pid in the pid file, the app exits cleanly, and launchd (`KeepAlive`) starts it again on a fresh log file. The email server's config path moves into the OS temp folder, which macOS empties at boot.

**Tech Stack:** Node.js 24 (type stripping), launchd, `newsyslog`, `pmset`, `fdesetup`.

**Spec:** [docs/PRD.md](../../PRD.md) section 9 (hosting and operations), FR-7 (`/healthz` part), section 12 (M5), EM-4 note on `db.sqlite3`.

## Global Constraints

- The app listens on `127.0.0.1` only. Port from `PORT`, default `8787`.
- LaunchDaemon label: `com.kovalchuk.mcp-hub`. File: `/Library/LaunchDaemons/com.kovalchuk.mcp-hub.plist`, owner `root:wheel`, mode `644`.
- The daemon runs as the owner (`UserName` = the user who ran `sudo`, `GroupName` = `staff`), with `RunAtLoad` true, `KeepAlive` true, `ThrottleInterval` 30.
- Log file: `<home>/Library/Logs/mcp-hub/mcp-hub.log` (stdout and stderr). Pid file: `<home>/Library/Logs/mcp-hub/mcp-hub.pid`.
- Rotation rule file: `/etc/newsyslog.d/mcp-hub.conf`. Rotate at 5 MB (`5120` KB), keep 7 files, compress with bzip2 (`J`), mode `600`, owner `<user>:staff`, signal `15` to the pid file.
- `/healthz` needs no key and shows no secrets, no keys and no content: only server names, `ok`/`down` and a reason code (FR-7).
- No new dependencies. Never read or print `.env`.
- Steps that need `sudo` or a reboot are marked (owner).

## Review Focus

1. Under launchd, `PATH` is minimal: `uvx` (in `/opt/homebrew/bin`) and `node` (nvm path) must still be found. Test in Task 2 (`plist PATH has the node dir and /opt/homebrew/bin`).
2. `.env` missing or invalid makes the app exit at start; launchd must not restart it in a tight loop. Test in Task 2 (`ThrottleInterval` is 30).
3. A repo path or home path with `&`, `<` or spaces must still give a valid plist. Test in Task 2 (`values are XML-escaped`, plus `plutil -lint` on the rendered file).
4. `/healthz` while a server is still starting or cannot start at all must answer quickly with `503`, not hang. Test in Task 1.
5. `/healthz` must not need or accept routing tricks: `/healthz?x=1` works, `/healthz/` and `/HEALTHZ` are `404`, and a request with a wrong `Authorization` header still gets health (the key is not checked). Test in Task 1.

---

## File Structure

| File | Change |
|---|---|
| `src/app.ts` | `GET /healthz` before routing |
| `src/main.ts` | write the pid file when `PID_FILE` is set |
| `scripts/service.ts` | render plist and newsyslog rule; `install` and `uninstall` |
| `servers.config.ts` | email `MCP_EMAIL_SERVER_CONFIG_PATH` in the OS temp folder |
| `.env.example` | drop the unused `LOG_DIR` line |
| `docs/PRD.md`, `README.md`, `docs/runbooks/m5-operations.md` | decisions and owner steps |

---

### Task 1: `/healthz` and the pid file

**Files:**
- Modify: `src/app.ts`, `src/main.ts`
- Test: `test/app.test.ts`, `test/main.test.ts`

**Interfaces:**
- `GET /healthz` (any `Authorization` header is ignored). Body: `{ "status": "ok" | "down", "servers": { "<name>": { "status": "ok" } | { "status": "down", "reason": "starting" | "unavailable" } } }`. HTTP `200` when every server is `ok`, else `503`. `reason` maps `Upstream.state`: `"starting"` → `starting`, `"down"` → `unavailable`.
- Only the exact pathname `/healthz` and method `GET` match; other methods on `/healthz` get `405`.
- `main.ts`: if `PID_FILE` is set, write `String(process.pid)` to it after `listen` succeeds.

- [ ] **Step 1: Write the failing tests**

```ts
// test/app.test.ts (startTestHub: alpha and beta dummies)
test("healthz: 200 ok when all servers are up, no key needed", async () => {
  // GET /healthz -> 200, body deep-equals { status: "ok", servers: { alpha: { status: "ok" }, beta: { status: "ok" } } }
  // same with header Authorization: Bearer wrong -> 200
});
test("healthz: 503 down with reason while a server is down", async () => {
  // call alpha "crash" -> GET /healthz -> 503, servers.alpha deep-equals { status: "down", reason: "unavailable" } (or "starting"), servers.beta.status === "ok"
});
test("healthz: only the exact path and GET", async () => {
  // /healthz?x=1 -> 200; /healthz/ and /HEALTHZ -> 404; POST /healthz -> 405
  // body text never contains a key or a hash: JSON keys are only status, servers, reason
});
// test/main.test.ts
test("PID_FILE gets the process id", async () => {
  // start main.ts with PID_FILE=<tmp file>; after the listening line, the file content === String(child.pid)
});
```

- [ ] **Step 2: Run tests.** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `/healthz` at the top of the request handler, before `PATH_RE` routing and before `authenticate`. The access log line still covers it.
- [ ] **Step 4: Run tests.** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: /healthz and optional pid file"`

---

### Task 2: Service script (plist, rotation, install)

**Files:**
- Create: `scripts/service.ts`
- Test: `test/service.test.ts`

**Interfaces:**
- `interface ServiceOpts { user: string; home: string; repo: string; node: string /* absolute path */ }`
- `plistXml(o: ServiceOpts): string`: a launchd plist with:
  - `Label` `com.kovalchuk.mcp-hub`; `UserName` `o.user`; `GroupName` `staff`
  - `ProgramArguments` `[o.node, "--env-file=.env", "src/main.ts"]`; `WorkingDirectory` `o.repo`
  - `EnvironmentVariables`: `HOME` = `o.home`; `PATH` = `<dirname(o.node)>:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`; `PID_FILE` = `<home>/Library/Logs/mcp-hub/mcp-hub.pid`
  - `StandardOutPath` and `StandardErrorPath` = `<home>/Library/Logs/mcp-hub/mcp-hub.log`
  - `RunAtLoad` true; `KeepAlive` true; `ThrottleInterval` 30
  - every string value XML-escaped (`&`, `<`, `>`)
- `newsyslogConf(o: ServiceOpts): string`: 1 line, fields separated by whitespace:
  `<home>/Library/Logs/mcp-hub/mcp-hub.log  <user>:staff  600  7  5120  *  J  <home>/Library/Logs/mcp-hub/mcp-hub.pid  15`
  (a path with spaces is not supported by newsyslog: `newsyslogConf` throws `Error("log path must not contain spaces")`).
- CLI, run as `sudo "$(command -v node)" scripts/service.ts install|uninstall`:
  - requires `process.getuid() === 0` and `SUDO_USER`; `user` = `SUDO_USER`, `home` = `/Users/<user>`, `repo` = the repo root (from `import.meta.url`), `node` = `process.execPath`.
  - `install`: create the log folder (owned by `user:staff`, mode `700`); write the plist (`root:wheel`, `644`) and run `plutil -lint` on it (stop on failure); write `/etc/newsyslog.d/mcp-hub.conf` (`root:wheel`, `644`); `launchctl bootout system/com.kovalchuk.mcp-hub` (ignore "not loaded"); `launchctl bootstrap system <plist>`; print `installed; check: curl -s http://127.0.0.1:8787/healthz`.
  - `uninstall`: `launchctl bootout system/com.kovalchuk.mcp-hub` (ignore "not loaded"); remove both files; keep the logs.
  - any other argument: usage, exit 2. Not root: `run with sudo`, exit 1.

- [ ] **Step 1: Write the failing tests**

```ts
const o = { user: "koval", home: "/Users/koval", repo: "/Users/koval/dev/mcp-hub", node: "/Users/koval/.nvm/versions/node/v24.19.0/bin/node" };
test("plist has the label, user, program, working dir, logs and restart keys", () => {
  const x = plistXml(o);
  for (const s of ["<string>com.kovalchuk.mcp-hub</string>", "<key>UserName</key>\n\t<string>koval</string>",
    `<string>${o.node}</string>`, "<string>--env-file=.env</string>", "<string>src/main.ts</string>",
    "<string>/Users/koval/Library/Logs/mcp-hub/mcp-hub.log</string>", "<key>KeepAlive</key>\n\t<true/>",
    "<key>ThrottleInterval</key>\n\t<integer>30</integer>"]) assert.ok(x.includes(s), s);
});
test("plist PATH has the node dir and /opt/homebrew/bin", () => {
  assert.match(plistXml(o), /<string>\/Users\/koval\/\.nvm\/versions\/node\/v24\.19\.0\/bin:\/opt\/homebrew\/bin:/);
});
test("values are XML-escaped and the plist passes plutil -lint", () => {
  const x = plistXml({ ...o, repo: "/Users/koval/a & b <c>" });
  assert.ok(x.includes("/Users/koval/a &amp; b &lt;c&gt;"));
  // write x to a temp file; execFileSync("plutil", ["-lint", file]) does not throw
});
test("newsyslog rule rotates at 5 MB, keeps 7, signals 15 to the pid file", () => {
  assert.equal(newsyslogConf(o).trim().split(/\s+/).join(" "),
    "/Users/koval/Library/Logs/mcp-hub/mcp-hub.log koval:staff 600 7 5120 * J /Users/koval/Library/Logs/mcp-hub/mcp-hub.pid 15");
  assert.throws(() => newsyslogConf({ ...o, home: "/Users/a b" }), /spaces/);
});
```

Use the exact indentation your `plistXml` writes; the tests above assume 1 tab before keys inside the top `<dict>`. Adjust the 2 multi-line `includes` strings to your indentation, not the other way round.

- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** `scripts/service.ts` (pure functions exported; CLI under `import.meta.main`; `execFileSync` for `plutil`, `launchctl`, `chown`).
- [ ] **Step 4: Run tests.** `npm test && npm run typecheck`. Expected: PASS. Also run `node scripts/service.ts install` without sudo. Expected: `run with sudo`, exit 1.
- [ ] **Step 5: Commit.** `git commit -m "feat: LaunchDaemon and log rotation installer"`

---

### Task 3: Cache location, docs and the M5 runbook

**Files:**
- Modify: `servers.config.ts` (`MCP_EMAIL_SERVER_CONFIG_PATH` = `join(tmpdir(), "mcp-hub/mcp-email-server/config.toml")`, import `tmpdir` from `node:os`), `.env.example` (remove `LOG_DIR`), `docs/PRD.md`, `README.md`
- Create: `docs/runbooks/m5-operations.md`

Why the temp folder: the email server writes its mail metadata cache (`db.sqlite3`) next to `CONFIG_PATH`. Under the LaunchDaemon `TMPDIR` is not set, so `tmpdir()` is `/tmp`, which macOS empties at boot. In a terminal it is the per-user `$TMPDIR`, also emptied at boot. So no mail metadata survives a reboot, with no cleanup code.

- [ ] **Step 1: Change `servers.config.ts` and `.env.example`.** Run `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 2: Edit `docs/PRD.md`:** section 9 "Logs" row becomes: file `~/Library/Logs/mcp-hub/mcp-hub.log`, rotated by `newsyslog` at 5 MB, 7 files kept; rotation restarts the app (a few seconds). The EM-4 paragraph says the cache now lives in the OS temp folder and is gone after each reboot. Section 9 notes that `scripts/service.ts install` must run again after a Node upgrade (the plist stores the node path).
- [ ] **Step 3: Edit `README.md`:** a "Run as a service" section with install, uninstall, status (`curl -s http://127.0.0.1:8787/healthz`, `launchctl print system/com.kovalchuk.mcp-hub | head`), logs (`tail -f ~/Library/Logs/mcp-hub/mcp-hub.log`), and "stop the terminal `npm start` before install, both use port 8787". Replace "The app runs only while this terminal runs… M5" with a pointer to that section.
- [ ] **Step 4: Write `docs/runbooks/m5-operations.md`**, each step (owner) or (builder), short plain sentences:
  1. (builder) Stop any `npm start` in a terminal.
  2. (owner) `sudo "$(command -v node)" scripts/service.ts install`. Expect `installed`.
  3. (builder) `curl -s http://127.0.0.1:8787/healthz` shows `"status":"ok"` within 1 minute; `curl -s https://mcp.kovalchuk.win/healthz` the same from outside.
  4. (builder) `tail -n 5 ~/Library/Logs/mcp-hub/mcp-hub.log` shows the `listening` line.
  5. (owner) `sudo pmset -c sleep 0`. Check with `pmset -g custom` (AC Power: `sleep 0`).
  6. (owner) Rotation check: `sudo newsyslog -F -v -f /etc/newsyslog.d/mcp-hub.conf`. Expect a new `mcp-hub.log`, a `mcp-hub.log.0.bz2`, and `/healthz` ok again within 1 minute.
  7. (owner) Crash check: `kill -9 $(cat ~/Library/Logs/mcp-hub/mcp-hub.pid)`. Expect `/healthz` ok again within 1 minute.
  8. (owner) Restart test: `sudo fdesetup authrestart`. Do not log in. From the phone (mobile data), open `https://mcp.kovalchuk.win/healthz` within 5 minutes. Expect `"status":"ok"`. Then ask Claude to list 1 unread email.
  9. (owner) After login: `ls /tmp/mcp-hub` shows no `db.sqlite3` from before the restart.
  - End with `## Results`: "Not run yet."
- [ ] **Step 5: Commit.** `git commit -m "docs: M5 operations, cache in temp folder, runbook"`

---

## M5 done when

- `npm test` and `npm run typecheck` pass (Review Focus 1-5 included).
- Runbook steps 2-8 pass.

Not in M5 (stays in M4): the `healthTool` check every 6 hours and the macOS notification LaunchAgent (FR-7 second half, FR-8).
