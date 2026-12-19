# mcp-hub

mcp-hub puts several MCP servers behind 1 public HTTPS host, with 1 path for each server.
Each path needs a static API key.
Only the owner and the owner's agents use it.

| Path | Server | Access |
|---|---|---|
| `/email/mcp` | `mcp-email-server` 1.20.4 (ukr.net mailbox), started by `scripts/mcp-email-server-auth-plain.py` | read-only, 6 tools |
| `/medium/mcp` | `medium-reader-mcp` (commit `e5141b7`, built in `vendor/`) | read-only, 9 tools |
| `/time/mcp` | `mcp-server-time` 2026.12.18 (official reference server) | read-only, 2 tools; added by config only (M6) |

Production URL: `https://mcp.kovalchuk.win/<name>/mcp`.

Read [docs/PRD.md](docs/PRD.md) for the requirements and the decisions.

**Status (2026-12-19):** v1 is built and runs as a service. All 6 milestones are done. 3 optional live checks are still open: the M4 bad-cookie test, the M5 restart test and the M6 blocked-tool call. See "v1 status" in PRD section 12.

## How it works

```
Claude / agents --HTTPS--> Cloudflare --tunnel--> 127.0.0.1:8787 (mcp-hub) --stdio--> child MCP servers
```

- The app is 1 Node.js process. It listens on `127.0.0.1` only.
- The existing dashboard-managed Cloudflare Tunnel on the Mac forwards `mcp.kovalchuk.win` to the app.
- The app starts each server in `servers.config.ts` as a child process.
- The app checks the API key before it handles any MCP request.
- The app shows and runs only the tools in each server's `allowedTools`.
- The app writes 1 JSON log line for each tool call to stdout. The line holds no arguments and no results.

## Requirements

- macOS with Node.js 24 or newer.
- `uv` (for `uvx`), to run the email server.
- `git`, to build the Medium server.
- `cloudflared`, already installed as a system service for the tunnel.

Set up 1 time:

```bash
npm install
npm run vendor:medium
```

`npm run vendor:medium` builds the pinned Medium server into `vendor/`. Run it again only when the pinned commit changes.

## Files you edit

| File | What it holds | In git |
|---|---|---|
| `.env` | secrets and local settings: API key hashes, mail password, Medium cookies | no, never |
| `servers.config.ts` | the servers, their tool allowlists and their safety settings | yes |
| `.env.example` | the list of `.env` variables, with no secrets | yes |

Safety settings are in `servers.config.ts`, not in `.env`.
Examples are "no mail changes" and `mark_as_read: false`.
A value in `.env` cannot change them.

## Set up `.env`

1. Copy the template and protect the file:

   ```bash
   cp .env.example .env
   chmod 600 .env
   ```

2. Fill in the email values. Use a ukr.net password for external apps, not your main password. `MCP_EMAIL_SERVER_FULL_NAME` must not be empty.
3. Fill in `MEDIUM_SID` and `MEDIUM_UID`. Copy them from a logged-in medium.com browser session. They last about 1 year.
4. Add API keys. See the next section.

Never paste `.env` content into a chat, an issue or a commit.

## API keys

Each client gets its own key.
`.env` stores only the SHA-256 hash of each key, not the key itself.

### The `keys` command

`npm run keys` manages the `MCP_HUB_API_KEYS` line in `.env`. Never edit that line by hand.

```bash
npm run keys -- add <name> <paths>   # make a new random key and write its hash to .env
npm run keys -- remove <name>        # delete the key's entry from .env
npm run keys -- list                 # show names and paths (never hashes)
```

| Argument | Meaning | Rules |
|---|---|---|
| `--` | Tells npm that the next words go to the `keys` script, not to npm. | Always type it. |
| `add`, `remove`, `list` | What to do. | 1 of the 3. |
| `<name>` | A label for you. It shows in the call log as `"key":"<name>"`, so you know which client made each call. Clients never send it. | Lowercase letters, digits and `-`. Unique in `.env`. |
| `<paths>` | The servers this key may use. A path is a server name from `servers.config.ts`, the `<name>` in `/<name>/mcp`. | 1 path, or several joined with `,` and no spaces. |

### Make a key

`add` makes a key from 32 random bytes, writes only its SHA-256 hash to `.env`, and shows the plain key 1 time.
The plain key is not saved anywhere. Paste it into Claude or the agent at once.

Make 1 key for each client and each path. Put both in the name: `<client>-<path>`.
Then a leaked key opens only 1 path, and you can replace it without touching the other connectors.

```bash
# Claude, email connector: name "claude-email", path "email"
npm run keys -- add claude-email email

# Claude, Medium connector: name "claude-medium", path "medium"
npm run keys -- add claude-medium medium

# an agent that needs only Medium: name "digest-agent-medium", path "medium"
npm run keys -- add digest-agent-medium medium

# a key for 2 paths (allowed, but 1 key for each path is safer)
npm run keys -- add laptop-script email,medium
```

A key for a path that does not exist yet gets `404` until that server is in `servers.config.ts`.

After `add`, `.env` holds entries like this:

```
MCP_HUB_API_KEYS=claude-email:<hash>:email;claude-medium:<hash>:medium
```

Restart the app after each `add` or `remove`. The app reads `.env` only at startup.

### Revoke, replace or change a key

- **Revoke a key:** `npm run keys -- remove <name>`, then restart. The key gets `401` from then on.
- **Lost or leaked key:** `remove` it, `add` it again with the same name, restart, and paste the new key into the client.
- **Change the paths of a key:** `remove` it and `add` it again with the new paths, then update the client.

### Use a key

Send the key in the `Authorization` header: `Authorization: Bearer <key>`.
The app never reads a key from the URL.

| Response | Meaning |
|---|---|
| `401` | no key, or an unknown key |
| `403` | a valid key that does not allow this path |
| `404` | the path does not exist |

## Work in dev

Use the 2 dummy servers in `test/fixtures/servers.config.ts` (`alpha` and `beta`).
They need no secrets and never touch the real mailbox.
Use port `8788`, so dev does not collide with prod on `8787`.

1. Add a dev key. Keep the printed key for step 3.

   ```bash
   npm run keys -- add dev alpha,beta
   ```

2. Start the app with the dev config. Variables set in the shell win over `.env`.

   ```bash
   MCP_HUB_SERVERS_CONFIG=test/fixtures/servers.config.ts PORT=8788 npm start
   ```

   Expect: `mcp-hub listening on http://127.0.0.1:8788 (paths: /alpha/mcp, /beta/mcp; keys: N; config: test/fixtures/servers.config.ts)`.

3. In a second terminal, run the smoke test:

   ```bash
   MCP_HUB_KEY=<dev key> npm run smoke -- http://127.0.0.1:8788
   ```

   Expect: `alpha: ok (1 tools)` and `beta: ok (1 tools)`.

4. When you are done, remove the dev key: `npm run keys -- remove dev`.

### Tests

```bash
npm test          # all tests, with real child processes
npm run typecheck # TypeScript check, no build step
```

The tests use `test/fixtures/servers.config.ts`. They never start the real email server.

### Check the real mailbox locally

`scripts/email-check.ts` checks the email path read-only against the real mailbox.
It reads the newest unread message and confirms that it stays unread.
It prints only counts and IDs, never subjects or text.
It needs at least 1 unread message in INBOX.

```bash
node --env-file=.env scripts/email-check.ts
```

Expect `still unread: yes` and `mutation blocked: yes`.

## Work with prod

### Start

```bash
npm start
```

Expect: `mcp-hub listening on http://127.0.0.1:8787 (paths: /email/mcp; keys: N; config: servers.config.ts)`.

The app runs only while this terminal runs. To start it at boot, see [Run as a service](#run-as-a-service).

### Run as a service

Stop any `npm start` in a terminal first. Both use port 8787.

```bash
# install: the app starts at boot and restarts if it exits
sudo "$(command -v node)" scripts/service.ts install

# uninstall: logs stay
sudo "$(command -v node)" scripts/service.ts uninstall

# status
curl -s http://127.0.0.1:8787/healthz
launchctl print system/com.kovalchuk.mcp-hub | head

# logs
tail -f ~/Library/Logs/mcp-hub/mcp-hub.log
```

Run `install` again after a Node upgrade. The service stores the path of `node`. The notification agent does the same: run `node scripts/notify.ts install` again. The full check list is in `docs/runbooks/m5-operations.md`.

Restart the service with this command:

```bash
sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub
```

### Check from outside

```bash
# no key: expect 401
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://mcp.kovalchuk.win/email/mcp

# with a key: expect "email: ok (6 tools)"
MCP_HUB_KEY=<agent key> npm run smoke -- https://mcp.kovalchuk.win email
```

### Connect Claude

1. In Claude, open Settings, then Connectors, then Add custom connector.
2. Set the URL to `https://mcp.kovalchuk.win/email/mcp`.
3. Set Auth to static header. Set the name to `authorization` and the value to `Bearer <claude key>`.

Add 1 connector for each path.

### Connect an agent

Use any MCP client with Streamable HTTP. Set the URL to `https://mcp.kovalchuk.win/<name>/mcp` and the header to `Authorization: Bearer <agent key>`.
Give each agent its own key, with only the paths it needs.

### Logs

- The app writes 1 JSON line to stdout for each tool call: `time`, `path`, `tool`, `key` (the key name), `ms`, `result` (`ok`, `error`, `blocked` or `unavailable`).
- Child servers write to stderr with the prefix `[<name>] `. For email, only `WARNING`, `ERROR` and `CRITICAL` lines pass, each cut to 300 characters.

### Data on disk

The email server keeps a mail metadata cache (subjects and senders) in the OS temp folder (`/tmp/mcp-hub/mcp-email-server/` under the service).
The cache is gone after a reboot. It is also safe to delete when the app is stopped.
Attachments are never written to disk.

The Medium server uses `~/mcp-hub-data/medium-reader/` (`MEDIUM_READER_HOME`). With cookies in the env, it normally writes nothing there.

## Health checks and notifications

- The app calls `auth_status` on the Medium server at start. The check runs again 6 hours after a pass, and 30 minutes after a failure.
- `/healthz` shows `ok` or `down` for each server. A `down` server has 1 reason:
  - `starting`: the server is starting, or its first health check has not finished.
  - `unavailable`: the child is down or not built, for example `vendor/` is missing. Run `npm run vendor:medium`.
  - `auth`: Medium rejected the cookies. Put new cookies in `.env` and restart.
  - `check_failed`: the health check failed for another reason. It runs again after 30 minutes.
- A new failure writes 1 line to the hub log, for example `[health] medium: auth_status failed (auth)`. The same failure again writes no line. A recovery writes `[health] medium: ok`.

Install the notification agent. It shows a macOS notification 1 time for each new failure. It needs no `sudo`.

```bash
node scripts/notify.ts install
node scripts/notify.ts uninstall
```

- The agent checks `/healthz` every 300 seconds.
- Its log is `~/Library/Logs/mcp-hub/notify.log`.
- The first notification can ask you to allow notifications for Script Editor. Allow them.
- The agent stores the path of `node`. Run `install` again after a Node upgrade.
- After you put new cookies in `.env`, restart the service.

## Add a server

1. Add an entry to `servers.config.ts`: `command`, `args`, `env` (names of `.env` variables), `allowedTools`, and optional `fixedEnv`, `forceArgs`, `stderrKeep`, `healthTool` (a read-only tool that the app calls to check the server) and `healthAuthError` (a regex for the error text that means bad login).
2. Add its secrets to `.env` and the variable names to `.env.example`.
3. Add the new path to the keys that need it.
4. Restart, then run the smoke test with the new path.

The `time` entry in `servers.config.ts` is the smallest example: no secrets, 4 fields.

No proxy code changes are needed.

## More documents

- [docs/PRD.md](docs/PRD.md): requirements and decisions.
- [docs/runbooks/m1-connection-proof.md](docs/runbooks/m1-connection-proof.md): tunnel and Claude connector setup (done).
- [docs/runbooks/m3-email-path.md](docs/runbooks/m3-email-path.md): email path acceptance steps.
- [docs/runbooks/m4-medium-path.md](docs/runbooks/m4-medium-path.md): Medium path, health check and notification acceptance steps.
- [docs/runbooks/m6-extension-test.md](docs/runbooks/m6-extension-test.md): third server added by config only (FR-9).
