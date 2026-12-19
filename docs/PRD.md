# mcp-hub: Product Requirements Document

> Version: 1.0 (draft for owner approval). Date: 2026-12-18.
> Source: [PROJECT_BRIEF.md](./PROJECT_BRIEF.md) (GitHub issue koval-yurko/mcp-hub#1).
> Status: v1 built and in use since 2026-12-19. See "v1 status" at the end of section 12.

Labels in this document:

- **[Owner]**: the owner decided this.
- **[Brief]**: the brief stated this, and the owner did not change it.
- **[Call]**: the author of this PRD decided this. The owner can change it.
- **[Builder]**: the builder decides this during the build.

## 1. Summary

mcp-hub is a self-hosted service. It puts several MCP servers behind **1 public HTTPS host**, with **1 path for each server**. The first 2 servers are ukr.net email and Medium. More servers come later.

```
https://mcp.kovalchuk.win/email/mcp
https://mcp.kovalchuk.win/medium/mcp
https://mcp.kovalchuk.win/<next>/mcp
```

The service runs on the owner's MacBook. A Cloudflare Tunnel makes it public. Every client uses a static API key. **[Owner]**

## 2. Problem and intent

- ukr.net and Medium have no official MCP servers. Community servers exist, but they run locally over stdio. Remote clients such as claude.ai cannot reach them.
- Hosting and securing each server separately repeats the same work every time.

The owner wants their AI clients to read their own mail and their own Medium content from anywhere. The owner must be the only person with access. Adding a new server must be cheap.

## 3. Goals

| # | Goal |
|---|---|
| G1 | 1 public HTTPS host, with 1 path for each MCP server. |
| G2 | Read the owner's **existing** ukr.net mailbox from an AI client. **[Owner]** |
| G3 | Read Medium content that the owner's account can see, including member-only posts. |
| G4 | Add a new stdio MCP server with a config entry and its secrets only. |
| G5 | Only clients with a valid API key have access. Only the owner makes keys. |
| G6 | The service starts again by itself after a Mac restart. **[Owner]** |

## 4. Non-goals for v1

- OAuth or Auth0. A later version can add it. **[Owner]**
- Multiple users or teams.
- An admin UI.
- 1 merged MCP endpoint for all tools.
- Sending email, or any change to the mailbox (move, delete, flag, mark as read).
- Medium actions that change the account (follow, clap, edit lists, mute).
- Container isolation for each server. See section 10.3. **[Owner]**
- Hosting on Kubernetes or a VPS. **[Owner]**

**Anti-goals.** v1 fails, even if it works, when one of these is true:

- An agent can change or send mail.
- A request without a valid key, or with a revoked key, can call a tool.
- Mail content or article content goes into the logs.

## 5. Users and clients

| Client | How it connects | Auth |
|---|---|---|
| Claude (claude.ai, desktop, mobile) | 1 custom connector for each path | Static API key in the `authorization` header. Claude calls this auth type `static_headers`. **[Owner]** |
| The owner's own AI agents (no browser) | Streamable HTTP to the same paths | Static API key for each agent, same header **[Owner]** |

There is 1 user: the owner. The owner does all steps that need their own accounts or `sudo` on the Mac (see section 12). **[Call]**

## 6. Architecture

### 6.1 Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| A. 1 Node.js/TypeScript app on the Mac. The app spawns stdio children and serves Streamable HTTP. launchd keeps the app and `cloudflared` running. | Lowest RAM, no Docker, easy logs. All children run as 1 OS user. | **Chosen [Owner]** |
| B. The same app inside Docker Desktop. | All dependencies in 1 image. Docker Desktop starts only after a user logs in, and uses about 2 GB of RAM. | Rejected |
| C. An existing gateway (agentgateway, supergateway) for each server. | Less code. The gateway must support API keys and tool allowlists for each path. More parts to run. | Rejected |

### 6.2 Components

```
Claude / own agents
        | HTTPS, Authorization: Bearer <key>
        v
Cloudflare edge  --(Cloudflare Tunnel)-->  cloudflared (launchd daemon)
                                                 |
                                                 v  http://127.0.0.1:<port>
Node.js app (launchd daemon, 1 process, 1 port, listens on localhost only)
 |- API key check
 |- /healthz
 |- /email/mcp   -> stdio child: mcp-email-server (Python, through uv)
 |- /medium/mcp  -> stdio child: medium-reader-mcp (Node.js)
 '- /<next>/mcp  -> 1 more config entry
```

- **Proxy layer:** the official MCP TypeScript SDK. For each path, the app is an MCP client to the child and an MCP server to the caller. **[Brief]**
- **Child model [Call]:** 1 child process for each server, shared by all sessions on that path. The app forwards `tools/list` (filtered) and `tools/call` (checked). If a server later needs 1 child for each session, the builder may change this for that server.
- **Bind address:** the app listens on `127.0.0.1` only. Only `cloudflared` can reach it. **[Call]**

### 6.3 Server config

Each server is 1 entry in a TypeScript or JSON config file. The format is **[Builder]**. Example:

```ts
medium: {
  command: "node",
  args: ["./vendor/medium-reader-mcp/dist/cli.js"],
  env: ["MEDIUM_SID", "MEDIUM_UID"],          // names only; values come from .env
  allowedTools: ["auth_status", "get_feed", "read_post", "search_posts", ...],
  healthTool: "auth_status",                   // optional, see FR-7
  healthAuthError: "^Authentication required", // result text that means reason `auth`
}
```

## 7. Functional requirements

Each requirement has an acceptance check. A check marked "test" needs an automated test. A check marked "manual" is done by hand at the named milestone.

| # | Requirement | Acceptance check |
|---|---|---|
| FR-1 | The app serves each configured server at `/<name>/mcp` over Streamable HTTP. | Test: with 2 dummy servers, `tools/list` on each path returns only that server's tools. |
| FR-2 | The app reads the key only from `Authorization: Bearer <key>`. It never reads a key from the URL or a query parameter. A request with no key or an unknown key gets `401`. A known key on a path it does not allow gets `403`. | Test: no key returns `401`. A key in `?key=` returns `401`. A key for `/email` returns `403` on `/medium`. |
| FR-3 | Each key has a name and a list of allowed paths. The config stores only a SHA-256 hash of each key. The compare takes constant time. A removed key stops working after an app restart. | Test: a key works on its allowed paths. After its line is removed and the app restarts, it returns `401`. |
| FR-4 | The app enforces a tool allowlist for each server. `tools/list` hides tools not on the list. `tools/call` for such a tool returns an MCP error and does not reach the child. | Test: a call to a blocked tool returns an error, and the child gets no call. Manual (M3, M4): repeat on the real servers. |
| FR-5 | Each child receives only the env vars named in its config entry, plus `PATH` and `HOME`. | Test: a dummy child that prints its env shows no other server's secrets. |
| FR-6 | If a child crashes, the app restarts it with backoff. Other paths keep working. While the child is down, calls to its path return an MCP error. | Test: kill 1 dummy child. The other path keeps answering, and the killed one recovers. |
| FR-7 | `GET /healthz` needs no key and reports only `ok` or `down` for each server, with a short reason code. It shows no secrets and no content. If a server has a `healthTool`, the app calls it every 6 hours, and 30 minutes after a failure **[Call]**. For Medium this is `auth_status`, which detects expired cookies. The reason codes are `starting`, `unavailable`, `auth` and `check_failed`. | Manual (M4): with a bad `MEDIUM_SID`, `/healthz` shows Medium as `down` with reason `auth`. |
| FR-8 | When a health check fails, the app writes 1 warning line to the log. A small LaunchAgent runs after the owner logs in, reads `/healthz` and shows a macOS notification 1 time for each new failure. A LaunchDaemon cannot show notifications, so this part is a LaunchAgent. **[Call]** | Manual (M4): the notification appears 1 time. |
| FR-9 | Adding a stdio MCP server needs only a config entry, its secrets in `.env`, and an app restart. No new proxy code. | Manual (M6): add a third server this way. |

### 7.1 Email server (ukr.net)

| Setting | Value |
|---|---|
| Server | `mcp-email-server` 1.20.4, run through `uvx` and the launcher `scripts/mcp-email-server-auth-plain.py` (IMAP `AUTHENTICATE PLAIN` instead of `LOGIN`; ukr.net drops `LOGIN` after many logins) **[Brief]** |
| IMAP | `imap.ukr.net:993`, SSL/TLS |
| SMTP | Not configured in v1 |
| Login | Full address and a ukr.net password for external apps, not the main password |
| Mailbox | The owner's existing mailbox **[Owner]** |

Requirements:

- **EM-1.** Set `MCP_EMAIL_SERVER_ALLOWED_MUTATIONS` and `MCP_EMAIL_SERVER_ACCOUNT_ALLOWED_MUTATIONS` to an empty value in `fixedEnv` (the per-account value overrides the global one) in `servers.config.ts`. In version 1.20.4, an unset variable means all mutations (`draft, organize, delete, send, append`). Only a set, empty value means none. A blocked mutation returns `Mutation class '<grant>' is not allowed for this account`.
- **EM-2.** The app allowlist has 6 tools: `list_available_accounts`, `list_mailboxes`, `list_email_tags`, `list_emails_metadata`, `get_emails_content` and `get_attachment_content`. The builder took the list from the pinned version and checked each tool in the code. **[Builder]**
- **EM-3.** Reading a message must not mark it as read. Version 1.20.4 fetches bodies with `BODY.PEEK[]`. The app also forces `mark_as_read: false` on `get_emails_content`. This matters because the mailbox is the owner's real mailbox.
- **EM-4.** Attachments are read only through `get_attachment_content`. No attachment is written to the Mac's disk. `download_attachment` is blocked. The mail metadata cache (`db.sqlite3`) lives in the OS temp folder, next to the email server config. The OS empties that folder at each reboot, so the cache is gone after each reboot. **[Owner]**

  The email server still writes 2 other files. An unfiltered `list_emails_metadata` call builds a SQLite metadata index (subject and sender per message) in the OS temp folder: `/tmp/mcp-hub/mcp-email-server/` under the service, the per-user `$TMPDIR` when run from a terminal. A `get_emails_content` result larger than 8 MB goes to `$TMPDIR/mcp-email-server-results-*` until the child exits. `db.sqlite3` is a mail metadata cache. macOS empties the temp folder at boot.

Acceptance (M3):

1. From Claude, list and read 1 message. Then check in the ukr.net web UI that the message is still unread and nothing moved.
2. A call to each blocked tool returns an error.
3. Read 1 attachment through `get_attachment_content`.

### 7.2 Medium server

| Setting | Value |
|---|---|
| Server | `wkbaran/medium-reader-mcp` v0.8.0, commit `e5141b717624b0416748ade1c4fa8fcc247ed654`, code reviewed on 2026-12-18 **[Brief]** |
| Auth | `MEDIUM_SID` and `MEDIUM_UID` cookies (they last about 1 year) |
| Allowed tools | `auth_status`, `get_feed`, `read_post`, `get_recent_posts`, `search_posts`, `list_following`, `list_reading_lists`, `get_list`, `get_reading_history` |
| Blocked tools | `follow`, `unfollow`, `mute`, `unmute`, `save_to_list`, `remove_from_list`, `clap`, `undo_clap`, and any tool not in the allowed list |

Notes from the M2 check on 2026-12-18:

- Medium's Cloudflare blocks generic HTTP clients from the Mac (`curl` and Python got `403`). This server passes, because it uses HTTP/1.1 and a browser User-Agent. Do not replace its HTTP client.
- `MEDIUM_READER_HOME`, `MEDIUM_READER_RATE=30/min` and `MEDIUM_READER_CLASSIFIER=off` are fixed in `servers.config.ts`. A value in `.env` cannot change them.
- The server also lists `rate_headings` and `interests_evidence`. They are not on the allowlist, so the app blocks them.
- `package.json` asks for Node 26 or newer. Node 24 ran it without errors. Install with `npm ci --ignore-scripts`.

Priority if time is short **[Call]**: 1. `read_post` by URL, 2. `get_feed`, 3. `search_posts`, 4. reading lists and history.

Acceptance (M4): from Claude, read 1 member-only post in full, from the Mac's real network.

## 8. Claude connection requirements

- Each path is a separate custom connector in Claude.
- Auth type: static header (`static_headers`). The header name is `authorization` and the value is `Bearer <key>`. Claude docs say standard header names such as `authorization` work for every connector. **[Owner]**
- Claude gets its own key, with access to all paths. Each agent gets a separate key.
- No OAuth metadata endpoints in v1.
- Claude docs say that secrets in the URL are not allowed. FR-2 follows this.
- **Check in M1:** add a connector with a static header in the Claude UI, and confirm that the header reaches the app. If the plan or the UI does not offer this, stop and tell the owner. The fallback is OAuth, which is out of scope for v1.

## 9. Hosting and operations

| Topic | Requirement |
|---|---|
| Host | The owner's MacBook, always at home, lid open, on power. **[Owner]** |
| Public access | The existing dashboard-managed Cloudflare Tunnel on the Mac (system service `com.cloudflare.cloudflared`), public hostname `mcp.kovalchuk.win` to `http://127.0.0.1:<port>`. The `kovalchuk.win` zone is on the owner's Cloudflare account. **[Owner]** |
| Start after restart | The app and `cloudflared` run as **LaunchDaemons** with a `UserName` key. They start at boot, before login, and launchd restarts them if they exit (`KeepAlive`). **[Call]** |
| Sleep | No system sleep while on power (`pmset -c sleep 0`, or an equal setting). The display may sleep. **[Call]** |
| Secrets | `.env` file, mode `600`, outside git. `.env.example` is committed. |
| Logs | File `~/Library/Logs/mcp-hub/mcp-hub.log`. `newsyslog` rotates it at 5 MB and keeps 7 files. Rotation restarts the app, which takes a few seconds. **[Builder]** |
| Node upgrade | The service plist stores the absolute path of `node`. After a Node upgrade, run `scripts/service.ts install` again. **[Builder]** |
| Repo | Private for now **[Call]**. |

**Known limit (FileVault).** If FileVault is on, the disk stays locked after a restart until a user logs in. The service cannot start before that. For a planned restart, use `sudo fdesetup authrestart`. After an unplanned restart (power cut, crash), the service is offline until the owner logs in. This PRD does not ask to turn FileVault off.

Acceptance (M5): restart the Mac with `fdesetup authrestart`. Without a login, both paths answer from outside the home network within 5 minutes.

## 10. Security

### 10.1 Rules

- Every MCP path needs a valid API key (FR-2, FR-3).
- Each server has a tool allowlist that the app enforces (FR-4).
- Each child gets only its own secrets (FR-5).
- No secrets in git.
- Emails, attachments and articles are untrusted content. They can contain instructions aimed at the agent. Read-only tools in v1 limit the damage.
- If sending email is added later, it needs a strict recipient allowlist.

### 10.2 API keys **[Owner]**

- 1 key for Claude and 1 key for each agent. Each key has at least 32 random bytes.
- The config stores the key name, its SHA-256 hash and its allowed paths. The plain key is shown 1 time when it is made.
- A small CLI command makes a key and prints the config line. **[Builder]** for the form.
- To revoke a key, remove its line and restart the app.
- Because the mailbox is the owner's real mailbox, give each agent the fewest paths it needs.
- A leaked key gives full read access to its paths until it is revoked. There is no expiry in v1. **[Call]**

### 10.3 Known limit (process isolation) **[Owner]**

All children run as 1 OS user. A compromised package could read another server's secrets from disk or from another process. v1 accepts this. Separate OS users or containers are a later step.

## 11. Logging **[Call]**

- Log for each tool call: time, path, tool name, key name, duration, result (`ok` or error code).
- **Never** log keys, tool arguments, tool results, message bodies, attachment content or article text.
- Child `stderr` goes to the log file of that server. The builder checks that the 2 v1 servers do not print content to `stderr`. If they do, the app drops those lines.

## 12. Milestones

Steps marked (owner) need the owner's accounts or `sudo`. The builder writes a short runbook for each of them. **[Call]**

| # | Milestone | Done when |
|---|---|---|
| M1 | Connection proof | 2 dummy servers on 2 paths, through the tunnel. Both are connected as Claude custom connectors with a static header (owner). 1 agent calls both with its own key. FR-1 to FR-6 pass. |
| M2 | Local server checks | On the Mac, without the app: read 1 ukr.net message and 1 member-only Medium post. Owner makes the ukr.net app password and gets the Medium cookies (owner). |
| M3 | Email path | Section 7.1 acceptance passes. |
| M4 | Medium path | Section 7.2 acceptance, FR-7 and FR-8 pass. |
| M5 | Operations | LaunchDaemons, sleep setting (owner), logs, `/healthz` and the section 9 restart check pass. |
| M6 | Extension test | FR-9 passes with a third server. The builder picks the server. Server: `mcp-server-time` 2026.12.18 at `/time/mcp`. |

M2 result (email part, run 2026-12-18 with `node --env-file=.env scripts/email-check.ts`, owner approved):

- The server lists 6 tools.
- Unread count is 4 before and 4 after the read. The message is still unread.
- The read returns 582 body characters.
- The newest unread message has no attachment. The attachment read is checked in M3 runbook step 9.
- A mutation call is blocked.
- The server prints 0 warnings. The script exits with code 0 and leaves no email server process.

### v1 status (2026-12-19)

All 6 milestones are built and pushed. The service runs as a LaunchDaemon and serves 3 paths: `/email/mcp`, `/medium/mcp` and `/time/mcp`.

| # | Result | Open live check |
|---|---|---|
| M1 | done | none |
| M2 | done | none |
| M3 | done | none |
| M4 | done | steps 11 to 14 (bad `MEDIUM_SID` gives `auth` and 1 notification) |
| M5 | done | steps 9 to 10 (restart with `fdesetup authrestart`) |
| M6 | done | steps 7 to 8 (live call to the blocked `get_time_ago`) |

The owner chose to skip the 3 open live checks. Automated tests cover the behavior of the M4 and M6 checks. Success criterion 7 in section 13 (back after a restart without a login) is not proven yet. Each runbook in `docs/runbooks/` says how to run its open check.

Known issues:

- About 1 of 5 email calls takes 60 s and fails with a provider timeout. A retry works. `mcp-email-server` opens a new IMAP connection for every call.
- Claude sometimes gets an HTTP `400` from the hub. Claude continues without problems. The cause is not known yet.

## 13. Success criteria for v1

1. Both paths work from Claude under `mcp.kovalchuk.win`.
2. Requests without a key, with an unknown key, or with a revoked key are rejected.
3. No tool that changes the mailbox or the Medium account can be called. Reading mail does not mark it as read.
4. No attachment is written to the Mac's disk.
5. A crash in 1 child does not stop the other server.
6. Adding a stdio MCP server needs a config entry and secrets, with no new proxy code.
7. After a restart with `fdesetup authrestart`, the service is back without a login.

## 14. Risks

| Risk | Impact | Response |
|---|---|---|
| The Claude static header option does not work as documented | No Claude access | Check first in M1 (section 8). |
| A leaked API key gives access to the real mailbox | Private mail exposed | Hashed keys, paths for each key, fast revoke, read-only tools. |
| Mac loses power or network | Service offline | Accept downtime. FileVault limit in section 9. |
| Medium changes its undocumented endpoints | Medium path stops | Pinned version. Server stays replaceable (alternative: `ZhgChgLi/mcp-medium-reader`). |
| Use conflicts with Medium's terms | Account restrictions | Owner reviews the terms before M4. |
| Medium package is new and little used | Security and upkeep risk | Code review and pinned commit before M2. |
| Prompt injection through email or articles | Unwanted agent actions | Read-only tools in v1. |

## 15. Decisions from the brief

| Topic | Brief proposal | Result |
|---|---|---|
| Architecture | Single Node.js app | Confirmed [Owner] |
| Proxy layer | Official MCP TypeScript SDK | Confirmed [Brief] |
| Login | Auth0 | **Changed:** static API keys for all clients. Auth0 later if needed. [Owner] |
| Email server | `mcp-email-server` through `uv` | Confirmed, with EM-3 and EM-4 [Brief] |
| Medium server | `wkbaran/medium-reader-mcp`, pinned | Confirmed [Brief] |
| Hosting | Home Kubernetes cluster | **Changed:** MacBook, Cloudflare Tunnel, launchd [Owner] |
| Repo name | `mcp-hub` | Confirmed [Brief] |

## 16. Answers to the brief's open questions

| # | Question | Answer |
|---|---|---|
| 1 | Existing or new mailbox? | Existing mailbox. [Owner] |
| 2 | Which Medium features matter most? | All read tools. Priority in section 7.2. [Call] |
| 3 | Is Kubernetes the final target? | No. MacBook with Cloudflare Tunnel. [Owner] |
| 4 | Public hostname? | `mcp.kovalchuk.win`. [Owner] |
| 5 | How do agents log in without a browser? | Static API key for each agent. [Owner] |
| 6 | Process or container isolation? | Process level in v1. [Owner] |
| 7 | Log tool calls? Keep email out of logs? | Metadata only. Section 11. [Call] |
| 8 | Detect expired Medium cookies? | `auth_status` health check, log line and macOS notification. FR-7, FR-8. [Call] |
| 9 | Next MCP servers? | **Open.** Unknown. The design is generic (FR-9). |
| 10 | Private or open source? | Private for now. [Call] |

## 17. Left to the builder

- Config file format, and the form of the key CLI.
- Exact email tool allowlist from the pinned version (EM-2).
- Log rotation method.
- Backoff values for child restart.
- Test framework.
- The third server for M6: `mcp-server-time` (decided 2026-12-19).

## 18. References

- mcp-email-server: https://github.com/Wh1isper/mcp-email-server
- medium-reader-mcp: https://github.com/wkbaran/medium-reader-mcp
- mcp-medium-reader (alternative): https://github.com/ZhgChgLi/mcp-medium-reader
- Claude connector authentication: https://claude.com/docs/connectors/building/authentication
- Cloudflare Tunnel: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/
