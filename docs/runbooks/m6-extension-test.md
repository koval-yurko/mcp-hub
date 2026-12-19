# M6 extension test runbook

This runbook proves FR-9: a third MCP server (`mcp-server-time`) works at `https://mcp.kovalchuk.win/time/mcp` after only a config entry and a restart, with no proxy code change.
Steps 1 to 5, 7 and 8 must pass. Step 6 is optional.

Each step says who runs it: (owner) or (builder).
Never put a key in this file.

## Steps

1. (builder) Run `git diff --stat f5e7ce0 -- src/`. Expect no output: no proxy code changed (FR-9).
2. (owner) Run `npm run keys -- add claude-time time`. Keep the printed key for steps 5 to 7. `.env` gets no other change.
3. (owner) Restart the service: `sudo launchctl kickstart -k system/com.kovalchuk.mcp-hub`.
4. (builder) Run `curl -s http://127.0.0.1:8787/healthz`. Expect `time` `ok` within 1 minute. The hub log shows `paths: /email/mcp, /medium/mcp, /time/mcp`. Then `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/time/mcp` prints `401`.
5. (owner) Run `MCP_HUB_KEY=<claude-time key> npm run smoke -- https://mcp.kovalchuk.win time`. Expect `time: ok (2 tools)`.
6. (owner) Optional: in Claude, add a connector `https://mcp.kovalchuk.win/time/mcp` with the header `authorization` = `Bearer <claude-time key>`. Ask: "What time is it in Kyiv, and what is 09:00 Kyiv time in New York?" Expect the correct current Kyiv time and a converted time.
7. (owner) Call the blocked tool directly. This step needs no Claude connector:

   ```bash
   curl -s -X POST https://mcp.kovalchuk.win/time/mcp \
     -H "Authorization: Bearer <claude-time key>" \
     -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_time_ago","arguments":{"days_ago":3}}}'
   ```

   Expect an error with `Tool \"get_time_ago\" is not allowed on /time/mcp`.
8. (builder) Check the call log lines for `"path":"time"`. They show only `time, path, tool, key, ms, result`. Step 7 gives exactly 1 line with `"tool":"get_time_ago"` and `"result":"blocked"`.

## Results

Never record keys here.

Run on 2026-12-19.

| Step | Result |
|---|---|
| 1. No proxy code change | pass (`git diff --stat f5e7ce0 -- src/` prints nothing) |
| 2. Make the key | pass (owner: `claude-time` for `time`; the hub now has 3 keys) |
| 3. Restart the service | pass (`paths: /email/mcp, /medium/mcp, /time/mcp; keys: 3`) |
| 4. Health and outside check | pass (`time` `ok`; outside `401`; 1 stderr line from `uvx`: `Installed 31 packages`) |
| 5. Smoke test | pass (owner; log shows `200`, `202`, `405`, `200` on `/time/mcp`) |
| 6. Claude connector (optional) | not run (no connector request in the log) |
| 7. Blocked tool | not run (the first `curl` got `401`, so the key was not accepted; the owner skipped a second try) |
| 8. Call log | not run (no `"path":"time"` call line, because no tool call reached the hub) |

Open item: steps 7 and 8 are not run. FR-9 is shown by steps 1 to 5: the third server works after a config entry and a restart, with no proxy code change. The tool allowlist for a config-only server (FR-4) is proven only by the automated tests and by the M3 and M4 runs on the other servers. To finish: run the step 7 `curl` with the real `claude-time` key, then check step 8.
