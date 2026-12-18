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

Not run yet. Record date and pass/fail per step (never keys or mail content).
