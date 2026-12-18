import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { UpstreamUnavailableError, type Upstream } from "./upstream.ts";

export interface CallLogEntry {
  time: string;
  path: string;
  tool: string;
  key: string;
  ms: number;
  result: "ok" | "error" | "blocked" | "unavailable";
}

export function createProxyServer(
  name: string,
  upstream: Upstream,
  allowedTools: string[],
  opts: { keyName: string; forceArgs?: Record<string, Record<string, unknown>>; logCall: (e: CallLogEntry) => void },
): Server {
  const server = new Server({ name: `mcp-hub/${name}`, version: "0.1.0" }, { capabilities: { tools: {} } });
  const unavailable = (e: unknown): never => {
    if (e instanceof UpstreamUnavailableError) throw new McpError(ErrorCode.InternalError, `server ${name} is unavailable, retrying`);
    throw e;
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = await upstream.listTools().catch(unavailable);
    return { tools: tools.filter((t) => allowedTools.includes(t.name)) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = req.params.name;
    const time = new Date().toISOString();
    const start = performance.now();
    let result: CallLogEntry["result"] = "error";
    try {
      if (!allowedTools.includes(tool)) {
        result = "blocked";
        throw new McpError(ErrorCode.InvalidParams, `Tool "${tool}" is not allowed on /${name}/mcp`);
      }
      // forced values always win over the caller's
      const args = { ...req.params.arguments, ...opts.forceArgs?.[tool] };
      const res = await upstream.callTool(tool, args).catch((e: unknown) => {
        if (e instanceof UpstreamUnavailableError) result = "unavailable";
        return unavailable(e);
      });
      result = res.isError ? "error" : "ok";
      return res;
    } finally {
      // metadata only: never arguments, results or the key itself (PRD 11)
      opts.logCall({ time, path: name, tool, key: opts.keyName, ms: Math.round(performance.now() - start), result });
    }
  });
  return server;
}
