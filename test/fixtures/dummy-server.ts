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
  { name: "write_thing", description: "stand-in write tool", inputSchema: obj },
];

const server = new Server({ name, version: "0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = req.params.name;
  received.push(tool);
  const reply = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  switch (tool) {
    case "echo": return reply(`${name}: ${req.params.arguments?.text}`);
    case "env_keys": return reply(JSON.stringify(Object.keys(process.env)));
    case "calls": return reply(JSON.stringify(received));
    case "crash": process.exit(1);
    case "write_thing": return reply("written");
    default: return { ...reply(`unknown tool ${tool}`), isError: true };
  }
});
await server.connect(new StdioServerTransport());
