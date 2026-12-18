# mcp-hub

mcp-hub puts several MCP servers behind 1 public HTTPS host, with 1 path for each server.
Each path needs a static API key.
Only the owner and the owner's agents use it.

| Path | Server | Access |
|---|---|---|
| `/email/mcp` | `mcp-email-server` 1.20.4 (ukr.net mailbox), started by `scripts/mcp-email-server-auth-plain.py` | read-only, 6 tools |
| `/medium/mcp` | `medium-reader-mcp` | planned (M4) |

Production URL: `https://mcp.kovalchuk.win/<name>/mcp`.

Read [docs/PRD.md](docs/PRD.md) for the requirements and the decisions.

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
- `cloudflared`, already installed as a system service for the tunnel.

Install the dependencies 1 time:

```bash
npm install
```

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
3. Add API keys. See the next section.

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

# later, when Medium exists (M4): name "claude-medium", path "medium"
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

Run `install` again after a Node upgrade. The service stores the path of `node`. The full check list is in `docs/runbooks/m5-operations.md`.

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

## Add a server

1. Add an entry to `servers.config.ts`: `command`, `args`, `env` (names of `.env` variables), `allowedTools`, and optional `fixedEnv`, `forceArgs` and `stderrKeep`.
2. Add its secrets to `.env` and the variable names to `.env.example`.
3. Add the new path to the keys that need it.
4. Restart, then run the smoke test with the new path.

No proxy code changes are needed.

## More documents

- [docs/PRD.md](docs/PRD.md): requirements and decisions.
- [docs/runbooks/m1-connection-proof.md](docs/runbooks/m1-connection-proof.md): tunnel and Claude connector setup (done).
- [docs/runbooks/m3-email-path.md](docs/runbooks/m3-email-path.md): email path acceptance steps.
