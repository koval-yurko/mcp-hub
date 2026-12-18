import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ServerConfig } from "./config.ts";

export class UpstreamUnavailableError extends Error {}

const DEFAULT_DELAYS = [1000, 2000, 5000, 10000, 30000];
const STABLE_MS = 60_000;

export function childEnv(config: ServerConfig, source: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of config.env) {
    const v = source[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export class Upstream {
  state: "starting" | "up" | "down" = "starting";
  #client?: Client;
  #stopped = false;
  #wake?: () => void;
  readonly name: string;
  readonly config: ServerConfig;
  #delays: number[];
  #env: NodeJS.ProcessEnv;

  constructor(
    name: string,
    config: ServerConfig,
    opts: { restartDelaysMs?: number[]; env?: NodeJS.ProcessEnv } = {},
  ) {
    this.name = name;
    this.config = config;
    this.#delays = opts.restartDelaysMs?.length ? opts.restartDelaysMs : DEFAULT_DELAYS;
    this.#env = opts.env ?? process.env;
  }

  start(): void {
    void this.#loop();
  }

  async #loop(): Promise<void> {
    let attempt = 0;
    while (!this.#stopped) {
      let upSince = 0;
      try {
        const transport = new StdioClientTransport({
          command: this.config.command,
          args: this.config.args,
          env: childEnv(this.config, this.#env),
          cwd: this.config.cwd,
          stderr: "pipe",
        });
        if (transport.stderr) {
          createInterface({ input: transport.stderr as unknown as NodeJS.ReadableStream }).on("line", (l) => console.error(`[${this.name}] ${l}`));
        }
        const client = new Client({ name: "mcp-hub", version: "0" });
        const closed = new Promise<void>((r) => { client.onclose = () => r(); });
        await client.connect(transport);
        if (this.#stopped) { await client.close(); break; }
        this.#client = client;
        this.state = "up";
        upSince = Date.now();
        await closed;
      } catch (e) {
        console.error(`[${this.name}] connect failed: ${(e as Error).message}`);
      }
      this.#client = undefined;
      if (this.#stopped) break;
      this.state = "down";
      if (upSince && Date.now() - upSince >= STABLE_MS) attempt = 0;
      const delay = this.#delays[Math.min(attempt++, this.#delays.length - 1)];
      await new Promise<void>((r) => {
        const t = setTimeout(r, delay);
        this.#wake = () => { clearTimeout(t); r(); };
      });
    }
  }

  #up(): Client {
    if (this.state !== "up" || !this.#client) throw new UpstreamUnavailableError(`server ${this.name} is unavailable`);
    return this.#client;
  }

  async listTools(): Promise<Tool[]> {
    return (await this.#up().listTools()).tools;
  }

  async callTool(name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {
    return (await this.#up().callTool({ name, arguments: args })) as CallToolResult;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#wake?.();
    await this.#client?.close();
  }
}
