# mcp-hub: Project Brief

> Input for the PRD. Last updated: 2026-12-18.
> Status: idea stage. Nothing has been built or tested yet.

## 1. Summary

A self-hosted service that puts several MCP servers behind **one public URL**, with a **dedicated path for each server**. The first two servers are email (ukr.net) and Medium. More will be added later.

```
https://<host>/email/mcp
https://<host>/medium/mcp
https://<host>/<next>/mcp
```

## 2. Problem

- ukr.net has no official MCP server that we could find. It does support IMAP and SMTP.
- Medium has no official MCP server that we could find. Unofficial ones can read posts through the user's own login.
- The available servers mostly run locally over stdio, so remote clients such as claude.ai can't reach them.
- Hosting and securing each server separately repeats the same work every time.

## 3. Goals

1. One public HTTPS URL, with one path per MCP server.
2. Read a ukr.net mailbox from an AI client.
3. Read Medium content available to the owner's account, including member-only posts.
4. Add a new MCP server mainly through configuration.
5. Only the owner can access it.

## 4. Non-goals (proposed for v1)

- Multiple users or teams
- An admin UI
- Merging all tools into a single MCP endpoint
- Sending email
- Medium actions that change the account (follow, clap, edit lists)

## 5. Users and clients

- **User:** the owner only.
- **Clients:** Claude (custom connectors) and the owner's own AI agents.

## 6. Requirements already stated

| # | Requirement |
|---|---|
| R1 | Several self-hosted MCP servers under one public URL |
| R2 | A dedicated path for each MCP server |
| R3 | Email access through `mcp-email-server` |
| R4 | Medium access to pages under the owner's account |
| R5 | New MCP servers can be added later |

## 7. Proposed solution

One Node.js/TypeScript app that starts each MCP server as a stdio child process and exposes it over Streamable HTTP.

```
Claude / own agents
        | HTTPS + OAuth
        v
Node.js app (one process, one port)
 |- token check + OAuth metadata
 |- /email/mcp   -> child process: mcp-email-server (Python, via uv)
 |- /medium/mcp  -> child process: medium-reader-mcp (Node.js)
 '- /<next>/mcp  -> one more config entry
```

### Example server entry

```ts
medium: {
  command: "node",
  args: ["./vendor/medium-reader-mcp/dist/cli.js"],
  env: ["MEDIUM_SID", "MEDIUM_UID"],
  allowedTools: ["get_feed", "read_post", "search_posts"],
}
```

### Proposed decisions (to confirm in the PRD)

| Topic | Proposal | Reason | Alternative |
|---|---|---|---|
| Architecture | Single Node.js app | Simplest option for a few personal servers | Gateway product plus one container per server |
| Proxy layer | Official MCP TypeScript SDK | No separate gateway or stdio bridge | agentgateway + supergateway |
| Login | Auth0 | Already in use | Another OAuth provider |
| Email server | `mcp-email-server` through `uv` | No email code to maintain | Small TypeScript server using `imapflow` |
| Medium server | `wkbaran/medium-reader-mcp`, pinned commit | Covers feed, full posts, search and lists | `ZhgChgLi/mcp-medium-reader` |
| Hosting | One container on the home Kubernetes cluster | Existing setup, always on | Mac or VPS with a process manager |
| Repo name | `mcp-hub` | Short and still fits as it grows | `mcp-gateway`, `mcp-switchboard` |

## 8. MCP servers in v1

### 8.1 Email (ukr.net)

| | Server | Port | Security |
|---|---|---|---|
| IMAP | `imap.ukr.net` | 993 | SSL/TLS |
| SMTP (not used in v1) | `smtp.ukr.net` | 465 | SSL/TLS |

- Log in with the full address and a password generated for external apps, not the main password.
- Main settings: `MCP_EMAIL_SERVER_EMAIL_ADDRESS`, `MCP_EMAIL_SERVER_PASSWORD`, `MCP_EMAIL_SERVER_IMAP_HOST`.
- Start read-only by setting `MCP_EMAIL_SERVER_ALLOWED_MUTATIONS` to empty. Confirm that write tools are really blocked.
- Leaving out SMTP is not enough: IMAP-only accounts can still change the mailbox.

### 8.2 Medium

- Session is passed through `MEDIUM_SID` and `MEDIUM_UID` cookies, which last about a year.
- A Medium membership is needed to read member-only posts in full.
- Read tools: `auth_status`, `get_feed`, `read_post`, `get_recent_posts`, `search_posts`, `list_following`, `list_reading_lists`, `get_list`, `get_reading_history`.
- Block in v1: `follow`, `unfollow`, `mute`, `unmute`, `save_to_list`, `remove_from_list`, `clap`, `undo_clap`.

## 9. Security

- Every MCP path requires a valid token.
- Access is limited to the owner's account. A valid login alone is not enough.
- Each server has a tool allowlist, enforced by the app.
- Each child process receives only its own secrets.
- Secrets never go into git: commit `.env.example` and ignore `.env`.
- Emails and articles are untrusted content and may contain instructions aimed at the agent.
- If sending email is added later, it needs a strict recipient allowlist.

**Known limit:** child processes running under one user are not truly isolated. A compromised package could potentially reach another server's secrets. Separate containers would reduce this risk.

## 10. Claude connection requirements

- An unauthenticated request returns `401` with a `WWW-Authenticate` header pointing to the resource metadata.
- The metadata `resource` value matches the full connector URL exactly, for example `https://<host>/email/mcp`.
- Metadata for each path is available at `/.well-known/oauth-protected-resource/<name>/mcp`.
- OAuth uses PKCE with S256.
- Claude registers through CIMD or DCR, or uses a client ID created in advance.
- Callback URL for the Claude apps: `https://claude.ai/api/mcp/auth_callback`.
- Each path is added to Claude as a separate custom connector.

## 11. Risks

| Risk | Impact | Response |
|---|---|---|
| Auth0 and Claude login fails with several paths | Blocks the whole project | Test first, with two dummy servers |
| Medium changes its undocumented endpoints | Medium server stops working | Pin a version and keep the server replaceable |
| Medium blocks server traffic | Medium server can't read posts | Test from the real hosting location early |
| Use conflicts with Medium's terms | Possible account restrictions | Review the terms before building |
| Medium package is new, with 0 stars when checked | Security and maintenance risk | Review the code and pin the commit |
| Prompt injection through email or articles | Unwanted agent actions | Read-only tools in v1 |

## 12. Suggested milestones

1. **Login proof:** two dummy servers on two paths, both connected to Claude through Auth0.
2. **Local server checks:** read a ukr.net message and a member-only Medium post.
3. **Email path:** read-only access end to end.
4. **Medium path:** read-only access end to end.
5. **Deployment:** public URL, secrets, logs and health check.
6. **Extension test:** add a third server using configuration only.

## 13. Draft success criteria

- Both paths work from Claude under the same host.
- Requests without a valid token, or from another account, are rejected.
- Write tools can't be called on either server.
- A crash in one child process doesn't stop the other server.
- Adding a stdio MCP server needs a config entry and secrets, with no new proxy code.

## 14. Open questions for the PRD

1. Should agents read an existing ukr.net mailbox, or is it a new one for agents only?
2. Which Medium features matter most: feed, search, reading lists, or reading a post by URL?
3. Is the home Kubernetes cluster the final hosting target?
4. What is the public hostname? `mcp.kovalchuk.work` is a candidate.
5. How will the owner's agents log in without a browser?
6. Is process-level separation acceptable, or is container isolation needed from the start?
7. Should tool calls be logged, and how do we keep email content out of the logs?
8. How should expired Medium cookies be detected and reported?
9. Which MCP servers are likely to come next?
10. Will the repo stay private or become open source?

## 15. References

- mcp-email-server: https://github.com/Wh1isper/mcp-email-server
- mcp-email-server docs: https://mcp-email-server.wh1isper.top/
- medium-reader-mcp: https://github.com/wkbaran/medium-reader-mcp
- mcp-medium-reader: https://github.com/ZhgChgLi/mcp-medium-reader
- Claude connector authentication: https://claude.com/docs/connectors/building/authentication
- Auth0 CIMD registration: https://auth0.com/docs/get-started/auth0-overview/create-applications/register-applications-with-cimd
- agentgateway (alternative): https://agentgateway.dev
- supergateway (alternative): https://github.com/supercorp-ai/supergateway
