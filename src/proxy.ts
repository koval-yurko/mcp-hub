import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { UpstreamUnavailableError, type Upstream } from "./upstream.ts";

export function createProxyServer(name: string, upstream: Upstream, allowedTools: string[]): Server {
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
    if (!allowedTools.includes(tool)) {
      throw new McpError(ErrorCode.InvalidParams, `Tool "${tool}" is not allowed on /${name}/mcp`);
    }
    return upstream.callTool(tool, req.params.arguments).catch(unavailable);
  });
  return server;
}
