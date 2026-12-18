import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createApp, type Route } from "../src/app.ts";
import type { CallLogEntry } from "../src/proxy.ts";
import { hashKey } from "../src/config.ts";
import { Upstream } from "../src/upstream.ts";

export async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

export function text(result: CallToolResult): string {
  const c = (result.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text");
  return c?.text ?? "";
}

// "nope" is allowed but unknown to the dummy, so it returns isError
export const TEST_ALLOWED = ["echo", "env_keys", "calls", "crash", "args", "nope"];

export async function startTestHub(opts: {
  logCall?: (e: CallLogEntry) => void;
  forceArgs?: Record<string, Route["forceArgs"]>;
} = {}): Promise<{
  baseUrl: string;
  keys: { all: string; alphaOnly: string };
  upstreams: Map<string, Upstream>;
  close(): Promise<void>;
}> {
  const upstreams = new Map<string, Upstream>();
  const routes = new Map<string, Route>();
  for (const name of ["alpha", "beta"]) {
    const u = new Upstream(
      name,
      { command: process.execPath, args: ["test/fixtures/dummy-server.ts", name], env: [], allowedTools: TEST_ALLOWED },
      { restartDelaysMs: [50, 100] },
    );
    u.start();
    upstreams.set(name, u);
    routes.set(name, { upstream: u, allowedTools: TEST_ALLOWED, forceArgs: opts.forceArgs?.[name] });
  }
  const keys = { all: randomBytes(32).toString("hex"), alphaOnly: randomBytes(32).toString("hex") };
  const server = createApp({
    routes,
    logCall: opts.logCall ?? (() => {}),
    keys: [
      { name: "all", hash: hashKey(keys.all), paths: ["alpha", "beta"] },
      { name: "alpha-only", hash: hashKey(keys.alphaOnly), paths: ["alpha"] },
    ],
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const close = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await Promise.all([...upstreams.values()].map((u) => u.stop()));
  };
  try {
    await waitFor(() => [...upstreams.values()].every((u) => u.state === "up"));
  } catch (e) {
    await close();
    throw e;
  }
  return { baseUrl: `http://127.0.0.1:${port}`, keys, upstreams, close };
}
