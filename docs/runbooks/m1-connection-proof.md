# M1 connection proof runbook

This runbook proves that Claude and an agent reach mcp-hub through the tunnel.
Steps 5, 6 and 7 must pass.

Each step says who runs it: (owner) or (builder).

## Before you start

Run `npm install` once.
Keep `.env` out of git and out of chat.
Never paste a key into chat, a commit or a repo file.

## Steps

### Step 1 (owner): use the existing tunnel

This Mac already runs a dashboard-managed Cloudflare Tunnel.
The service is `/Library/LaunchDaemons/com.cloudflare.cloudflared.plist`.
It starts at boot and reads its token from `/Library/Application Support/com.cloudflare.cloudflared/token`.
mcp-hub uses this tunnel. No `cloudflared tunnel login` is needed.

### Step 2 (owner): add the public hostname

In the Cloudflare dashboard, open Zero Trust, then Networks, then Tunnels.
Open the tunnel that runs on this Mac.
Open Public hostnames, then Add a public hostname.
Set Subdomain to `mcp`, Domain to `kovalchuk.win`, and Path to empty.
Set Service type to `HTTP` and URL to `127.0.0.1:8787`.
Save. Cloudflare creates the DNS record.

`deploy/cloudflared/config.example.yml` is only for a locally managed tunnel. This setup does not use it.

### Step 3 (owner): create the agent and Claude keys

Run `npm run keygen -- claude alpha,beta`.
Run `npm run keygen -- agent-smoke alpha,beta`.
Each command prints a plain key once, and a `.env` entry.
Join both entries with `;`.
Put the result in `MCP_HUB_API_KEYS` in `.env`.
Save both plain keys in a password manager.

### Step 4 (builder): start the app and the tunnel

In terminal 1, run `npm start`.
Expect a line like `mcp-hub listening on http://127.0.0.1:8787 (paths: /alpha/mcp, /beta/mcp; keys: N)`.
The tunnel already runs as a system service. Do not start a second one.
Keep the terminal open. Launchd for the app comes in M5.

### Step 5 (builder): outside check

Run `curl -s -o /dev/null -w "%{http_code}" -X POST https://mcp.kovalchuk.win/alpha/mcp`.
Expect `401`.
Any other output is a fail.

### Step 6 (owner): agent check

Run `MCP_HUB_KEY=<agent-smoke key> npm run smoke -- https://mcp.kovalchuk.win`.
Replace `<agent-smoke key>` with the plain agent-smoke key.
Expect lines that start with `alpha: ok` and `beta: ok`.

### Step 7 (owner): Claude connectors

In Claude, go to Settings, then Connectors, then Add custom connector.
Set the URL to `https://mcp.kovalchuk.win/alpha/mcp`.
Set Auth to static header.
Set the header name to `authorization`.
Set the value to `Bearer <claude key>`.
Replace `<claude key>` with the plain claude key.
Repeat the steps for `https://mcp.kovalchuk.win/beta/mcp`, with the same header.

In a new chat, ask Claude to call `echo` on each connector.
Expect replies that start with `alpha: ` and `beta: `.

### Step 8 (owner): stop if no header option

If the Add custom connector screen has no static header option, stop.
Do not try another auth method.
Report it. See PRD section 8, M1 check.

## Results

Run on 2026-12-18 (never record keys here).

| Step | Result |
|---|---|
| 1. Existing tunnel | pass |
| 2. Public hostname `mcp.kovalchuk.win` | pass (first tried `mcp.kovalchuk.work`: that zone uses DigitalOcean nameservers, so it did not resolve) |
| 3. Keys | pass (2 keys: `claude`, `agent-smoke`; hashes in `.env`, plain keys in `~/mcp-hub-keys.txt`, mode 600) |
| 4. App start | pass (`keys: 2`) |
| 5. Outside check | pass (`401`) |
| 6. Agent check | pass (`alpha: ok`, `beta: ok`) |
| 7. Claude connectors | pass (owner: both connectors added with the static `authorization` header; `echo` works on alpha and beta) |
| 8. Static header option | pass (option present) |
