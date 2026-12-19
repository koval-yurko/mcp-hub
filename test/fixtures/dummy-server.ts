import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const name = process.argv[2] ?? "dummy";
const received: string[] = [];
const obj = { type: "object" as const };
const tools = [
  { name: "echo", description: "echo", inputSchema: { ...obj, properties: { text: { type: "string" } } } },
  { name: "env_keys", description: "env var names", inputSchema: obj },
  { name: "calls", description: "tool names received", inputSchema: obj },
  { name: "crash", description: "exit 1", inputSchema: obj },
  { name: "args", description: "arguments as JSON", inputSchema: obj },
  { name: "write_thing", description: "stand-in write tool", inputSchema: obj },
  { name: "health", description: "health stand-in", inputSchema: obj },
];

const server = new Server({ name, version: "0" }, { capabilities: { tools: {} } });
if (process.argv.includes("--noisy")) {
  console.error("WARNING keep me");
  console.error("INFO secret subject line");
  console.error("ERROR " + "x".repeat(1000));
}
server.setRequestHandler(ListToolsRequestSchema, async (req) => {
  if (process.argv.includes("--loop-cursor")) return { tools, nextCursor: "again" };
  if (process.argv.includes("--paged")) {
    return req.params?.cursor === "p2" ? { tools: tools.slice(3) } : { tools: tools.slice(0, 3), nextCursor: "p2" };
  }
  return { tools };
});
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = req.params.name;
  received.push(tool);
  const reply = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  switch (tool) {
    case "echo": return reply(`${name}: ${req.params.arguments?.text}`);
    case "env_keys": return reply(JSON.stringify(Object.keys(process.env)));
    case "calls": return reply(JSON.stringify(received));
    case "crash": process.exit(1);
    case "args": return reply(JSON.stringify(req.params.arguments ?? {}));
    case "write_thing": return reply("written");
    case "health":
      if (process.argv.includes("--health-auth-fail")) return { ...reply("Authentication required: session rejected for user@example.com"), isError: true };
      if (process.argv.includes("--health-error")) return { ...reply("Error: fetch failed"), isError: true };
      return reply(JSON.stringify({ loggedIn: true, user: "user@example.com" }));
    default: return { ...reply(`unknown tool ${tool}`), isError: true };
  }
});
await server.connect(new StdioServerTransport());
