import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.argv[2];
const key = process.env.MCP_HUB_KEY;
if (!base || !key) {
  console.error("usage: MCP_HUB_KEY=<key> npm run smoke -- <baseUrl> [path ...]");
  process.exit(2);
}

let failed = false;
const paths = process.argv.length > 3 ? process.argv.slice(3) : ["alpha", "beta"];
for (const path of paths) {
  const client = new Client({ name: "smoke", version: "0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/${path}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      }),
    );
    const { tools } = await client.listTools();
    if (tools.some((t) => t.name === "echo")) {
      const r = await client.callTool({ name: "echo", arguments: { text: "smoke" } });
      if (r.isError) throw new Error("echo returned an error");
    }
    console.log(`${path}: ok (${tools.length} tools)`);
  } catch (e) {
    failed = true;
    console.log(`${path}: FAIL (${(e as Error).message})`);
  } finally {
    await client.close().catch(() => {});
  }
}
process.exit(failed ? 1 : 0);
