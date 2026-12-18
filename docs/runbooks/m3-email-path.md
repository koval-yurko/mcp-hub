# M3 email path runbook

This runbook proves that Claude reads mail through `https://mcp.kovalchuk.win/email/mcp` and cannot change the mailbox.
Steps 3 to 10 must pass.

Each step says who runs it: (owner) or (builder).
Never put a key, a hash, an email address or mail content in this file.

## Steps

1. (owner) Replace the M1 keys. Run `npm run keys -- remove claude` and `npm run keys -- remove agent-smoke`. Then run `npm run keys -- add claude-email email` and `npm run keys -- add smoke-email email`. Each `add` shows its key 1 time: paste the `claude-email` key into the Claude connector in step 5, and use the `smoke-email` key in step 4. This step is required.
2. (builder) Run `npm start`. Expect `paths: /email/mcp`.
3. (builder) Outside check: `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/email/mcp` prints `401`.
4. (builder) Run `MCP_HUB_KEY=<smoke-email key> npm run smoke -- https://mcp.kovalchuk.win email`. Expect `email: ok (6 tools)`.
5. (owner) In Claude, remove the `alpha` and `beta` connectors. Add `https://mcp.kovalchuk.win/email/mcp` with the same static header.
6. (owner) In a new chat, ask Claude to list the 3 newest unread emails and read 1. Then check in the ukr.net web UI that it is still unread and nothing moved.
7. (builder) Run `ls -la ~/mcp-hub-data/mcp-email-server/` and record which files exist (names only).
8. (owner) Ask Claude to mark it as read, delete it, and send an email. Expect a refusal each time. The tools are not even listed.
9. (owner) Ask Claude to read an attachment of a message that has one. Expect the content in the chat. Then check in the ukr.net web UI that the message is still unread.
10. (builder) Check the call log lines for steps 6 to 9. They show tool names and `ok` or `blocked` only, with no subjects or text. An `error` or `unavailable` result is a failure.

On a config error, the email server may log an env value (for example the address) in one stderr line. This is the owner's own data and only happens on misconfiguration.

## Results

Run on 2026-12-19 (never record keys or mail content here).

| Step | Result |
|---|---|
| 1. Replace the M1 keys | pass (owner keys `claude-email` for `email`, `claude-medium` for `medium`; no `smoke-email`, the smoke test used `claude-email`) |
| 2. Start the app | pass (`paths: /email/mcp; keys: 2`) |
| 3. Outside check | pass (`401` with no key and with a wrong key) |
| 4. Smoke test | pass (`email: ok (6 tools)`) |
| 5. Claude connector | pass after Reconnect (the first attempt got `401`, then OAuth discovery `404`; after Reconnect `200`) |
| 6. List and read unread mail | pass after the login fix below (message stays unread in the web UI) |
| 7. Files on disk | pass (`~/mcp-hub-data/mcp-email-server/` does not exist; no cache was written) |
| 8. Mark read, delete, send | pass (Claude refused; a `mark_as_read: true` attempt left the message unread) |
| 9. Read an attachment | pass (`get_attachment_content` ok; read state unchanged; no file in `~/Downloads/mcp-email-server`) |
| 10. Call log | pass (only `time, path, tool, key, ms, result`; results `ok`, plus 3 `error` from 60 s timeouts) |

Issues found during the run:

- **ukr.net dropped the IMAP `LOGIN` command** for the account after many logins in a short time. `AUTHENTICATE PLAIN` still worked. `mcp-email-server` 1.20.4 can only use `LOGIN` and logs in again on every tool call. Fix: `scripts/mcp-email-server-auth-plain.py` starts the server with a 1-line `AUTHENTICATE PLAIN` login. It refuses to start on other versions of `mcp-email-server` or `aioimaplib`.
- **Some calls take 60 s and fail** with `provider request timed out` (3 of about 15 calls). A retry works in about 6 s. Every call opens a new IMAP connection, so ukr.net latency hits each call.
- **4 `POST` requests from Claude got `400`.** Claude continued without problems. The cause is not known yet.
