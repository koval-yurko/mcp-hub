# M4 Medium path runbook

This runbook proves that Claude reads Medium through `https://mcp.kovalchuk.win/medium/mcp`, cannot change anything, and that expired cookies cause a notification.
Steps 4 to 14 must pass.

Each step says who runs it: (owner) or (builder).
Never put a key, a cookie or article text in this file.

## Steps

1. (builder) Run `npm run vendor:medium`, then `npm test`. Expect the `built` line and all tests pass.
2. (owner) Check that `.env` has `MEDIUM_SID` and `MEDIUM_UID` (from M2). If you lost the `claude-medium` key, run `npm run keys -- remove claude-medium`, then `npm run keys -- add claude-medium medium`.
3. (owner) Restart the service: `sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub`.
4. (builder) Run `curl -s http://127.0.0.1:8787/healthz`. Expect `medium` `ok` within 1 minute. Then `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/medium/mcp` prints `401`.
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

## Results

Never record keys, cookies or article text here.

Run on 2026-12-19.

| Step | Result |
|---|---|
| 1. Build and test | pass (`built` line for `e5141b7`; `npm test` 74/74) |
| 2. Check `.env` and key | pass (owner; existing `claude-medium` key) |
| 3. Restart the service | pass (`paths: /email/mcp, /medium/mcp; keys: 2`) |
| 4. Health and outside check | pass (`medium` `ok`, so the first `auth_status` check passed; outside `401`) |
| 5. Smoke test | pass (owner: `medium: ok (9 tools)`) |
| 6. Claude connector | pass (owner) |
| 7. Read a member-only post | pass (owner: full text; log `get_feed` 2x and `read_post` 1x, `ok`) |
| 8. Clap, follow, save | pass (Claude refused; the tools are not listed, so no call reached the hub) |
| 9. Call log | pass (only `time, path, tool, key, ms, result`; all `ok`; no `[medium]` stderr lines) |
| 10. Install the notification agent | pass (owner: `installed`; first run exit code 0, no notification because all servers are `ok`) |
| 11. Set a bad cookie | not run (owner skipped the bad-cookie test) |
| 12. Health shows `auth` | not run |
| 13. One notification | not run |
| 14. Restore the cookie | not run (the real cookie was never changed) |

Issues found during the run:

- **Open item: steps 11 to 14 are not run.** Builder steps 12 and 14 need owner step 11 (a bad `MEDIUM_SID` in `.env`), and the owner skipped it. To finish: set `MEDIUM_SID=bad`, save, restart, then continue from step 12. Until then, FR-7 (`auth` on `/healthz`) and FR-8 (1 notification) are proven only by automated tests (`test/health.test.ts`, `test/main.test.ts`, `test/notify.test.ts`), not on the live service.
- **4 `POST` requests from Claude got `400`**, the same as in M3. Claude continued without problems. The cause is not known yet.
