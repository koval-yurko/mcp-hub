# M5 operations runbook

Run the steps in order. Each step names who runs it.

1. (builder) Stop any `npm start` in a terminal.
2. (owner) Run `cd ~/dev/test/mcp-hub`, then `sudo "$(command -v node)" scripts/service.ts install`. Expect `installed`. macOS may show "Background Items Added". Leave the item allowed in System Settings > General > Login Items, or the service never starts.
3. (builder) Run `curl -s http://127.0.0.1:8787/healthz`. Expect `"status":"ok"` within 1 minute. Run `curl -s https://mcp.kovalchuk.win/healthz`. Expect the same from outside.
4. (builder) Run `tail -n 5 ~/Library/Logs/mcp-hub/mcp-hub.log`. Expect the `listening` line. Run `ls -l ~/Library/Logs/mcp-hub` and record the owner of `mcp-hub.log` (it may be root until the first rotation; that is fine).
5. (owner) Run `sudo pmset -c sleep 0`. Check with `pmset -g custom`. Expect `sleep 0` under AC Power.
6. (owner) Rotation check. Run `sudo newsyslog -F -v -f /etc/newsyslog.d/mcp-hub.conf`. Expect a new `mcp-hub.log` and a `mcp-hub.log.0.bz2`. Expect `/healthz` ok again within 1 minute.
7. (owner) Crash check. Run `kill -9 $(cat ~/Library/Logs/mcp-hub/mcp-hub.pid)`. Expect `/healthz` ok again within 1 minute.
8. (builder) Run `mkdir -p /tmp/mcp-hub/mcp-email-server && touch /tmp/mcp-hub/mcp-email-server/marker`.
9. (owner) Restart test. Run `sudo fdesetup authrestart`. Do not log in. From the phone (mobile data), open `https://mcp.kovalchuk.win/healthz` within 5 minutes. Expect `"status":"ok"`. Then ask Claude to list 1 unread email.
10. (owner) After login, run `ls /tmp/mcp-hub/mcp-email-server/marker`. Expect "No such file or directory".

If something fails: run `sudo "$(command -v node)" scripts/service.ts uninstall`, then start the app with `npm start` as before.

## Results

Run on 2026-12-19.

| Step | Result |
|---|---|
| 1. No terminal hub | pass (port 8787 free) |
| 2. Install | pass (`installed`; plist and newsyslog rule owned by `root:wheel`) |
| 3. `/healthz` | pass (`{"status":"ok","servers":{"email":{"status":"ok"}}}` locally and through `https://mcp.kovalchuk.win`) |
| 4. Log file | pass (`listening` line present; `mcp-hub.log` owned by `koval:staff`, so launchd created it as the user) |
| 5. Sleep | pass (`pmset -g custom` already showed `sleep 0` under AC Power; no change needed) |
| 6. Rotation | pass on the second attempt (the first command did not run): `mcp-hub.log.0.bz2` created, new `mcp-hub.log` is `koval:staff 600`, new pid, `/healthz` ok |
| 7. Crash | pass (after `kill -9`, launchd restarted the hub in 6 s; `/healthz` ok) |
| 8. Marker | pass (marker created) |
| 9. Restart test | not run (owner skipped it on 2026-12-19) |
| 10. Marker gone | not run (needs step 9) |
