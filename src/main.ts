import { parseApiKeys, validateServers, type ApiKey, type ServerConfig, type ServersConfig } from "./config.ts";
import { Upstream } from "./upstream.ts";
import { createApp, type Route } from "./app.ts";
import { startHealthChecks } from "./health.ts";
import { rmSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// MCP_HUB_SERVERS_CONFIG: absolute or repo-root-relative path; tests point it at a dummy config.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const configPath = resolve(repoRoot, process.env.MCP_HUB_SERVERS_CONFIG || "servers.config.ts");
const servers = ((await import(pathToFileURL(configPath).href)) as { default: ServersConfig }).default;

const fail = (lines: string[]): never => {
  for (const l of lines) console.error(l);
  process.exit(1);
};

let keys: ApiKey[] = [];
try {
  keys = parseApiKeys(process.env.MCP_HUB_API_KEYS);
} catch (e) {
  fail([(e as Error).message]);
}
const problems = validateServers(servers, process.env);
if (problems.length) fail(problems);
if (keys.length === 0) console.warn("warning: no API keys configured, every request will get 401");

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail(["mcp-hub: invalid PORT"]);

const upstreams: Upstream[] = [];
const routes = new Map<string, Route>();
const stopHealth: (() => void)[] = [];
for (const [name, config] of Object.entries<ServerConfig>(servers)) {
  const upstream = new Upstream(name, config);
  upstream.start();
  upstreams.push(upstream);
  const route: Route = { upstream, allowedTools: config.allowedTools, forceArgs: config.forceArgs };
  routes.set(name, route);
  if (config.healthTool) stopHealth.push(startHealthChecks(name, route, { tool: config.healthTool, authError: config.healthAuthError }));
}

const server = createApp({ routes, keys });
server.on("error", async (err) => {
  console.error(`mcp-hub: cannot listen on ${host}:${port}: ${err.message}`);
  await Promise.all(upstreams.map((u) => u.stop()));
  process.exit(1);
});
server.listen(port, host, () => {
  const paths = [...routes.keys()].map((n) => `/${n}/mcp`).join(", ");
  console.log(`mcp-hub listening on http://${host}:${port} (paths: ${paths}; keys: ${keys.length}; config: ${relative(repoRoot, configPath) || configPath})`);
  if (process.env.PID_FILE) writeFileSync(process.env.PID_FILE, String(process.pid)); // log rotation signals this pid
});

const shutdown = async () => {
  if (process.env.PID_FILE) rmSync(process.env.PID_FILE, { force: true });
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  for (const stop of stopHealth) stop();
  await Promise.all(upstreams.map((u) => u.stop()));
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
