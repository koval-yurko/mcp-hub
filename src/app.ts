import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { authenticate } from "./auth.ts";
import type { ApiKey } from "./config.ts";
import type { HealthReason } from "./health.ts";
import { createProxyServer, type CallLogEntry } from "./proxy.ts";
import type { Upstream } from "./upstream.ts";

export interface Route {
  upstream: Upstream;
  allowedTools: string[];
  forceArgs?: Record<string, Record<string, unknown>>;
  health?: HealthReason | "starting";
}

const PATH_RE = /^\/([a-z0-9-]+)\/mcp$/;

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

const stdoutLog = (e: CallLogEntry): void => {
  process.stdout.write(JSON.stringify(e) + "\n");
};

export function createApp(opts: { routes: Map<string, Route>; keys: ApiKey[]; logCall?: (e: CallLogEntry) => void }): http.Server {
  const logCall = opts.logCall ?? stdoutLog;
  return http.createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://x").pathname; // no query string: it could hold a key
    res.on("finish", () => console.error(`[http] ${req.method} ${pathname} ${res.statusCode}`));
    if (pathname === "/healthz") {
      if (req.method !== "GET") return json(res, 405, { error: "method not allowed" }, { allow: "GET" });
      const servers: Record<string, { status: "ok" } | { status: "down"; reason: "starting" | "unavailable" | HealthReason }> = {};
      for (const [n, r] of opts.routes) {
        const st = r.upstream.state;
        servers[n] = st === "up" ? (r.health ? { status: "down", reason: r.health } : { status: "ok" }) : { status: "down", reason: st === "starting" ? "starting" : "unavailable" };
      }
      const ok = Object.values(servers).every((v) => v.status === "ok");
      return json(res, ok ? 200 : 503, { status: ok ? "ok" : "down", servers });
    }
    try {
      const name = PATH_RE.exec(pathname)?.[1];
      const route = name ? opts.routes.get(name) : undefined;
      if (!name || !route) return json(res, 404, { error: "not found" });

      const auth = authenticate(req.headers.authorization, name, opts.keys);
      if (!auth.ok) {
        return json(res, auth.status, { error: auth.status === 401 ? "unauthorized" : "forbidden" }, {
          "www-authenticate": 'Bearer realm="mcp-hub"',
        });
      }

      if (req.method !== "POST") {
        return json(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
      }

      const server = createProxyServer(name, route.upstream, route.allowedTools, {
        keyName: auth.keyName,
        forceArgs: route.forceArgs,
        logCall,
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      console.error(`request failed: ${(e as Error).message}`);
      if (!res.headersSent) {
        json(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      } else {
        res.end();
      }
    }
  });
}
