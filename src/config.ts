import { createHash } from "node:crypto";

export interface ServerConfig {
  command: string;
  args: string[];
  env: string[];
  allowedTools: string[];
  cwd?: string;
  fixedEnv?: Record<string, string>;
  forceArgs?: Record<string, Record<string, unknown>>;
  stderrKeep?: string; // RegExp source
  healthTool?: string;
  healthAuthError?: string; // RegExp source, matched against the text of an isError result
}
export type ServersConfig = Record<string, ServerConfig>;
export interface ApiKey {
  name: string;
  hash: string;
  paths: string[];
}

export const NAME_RE = /^[a-z0-9-]+$/;
const HASH_RE = /^[0-9a-f]{64}$/;

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

// Messages never echo entry contents: they may hold hashes.
export function parseApiKeys(value: string | undefined): ApiKey[] {
  const keys: ApiKey[] = [];
  const entries = (value ?? "").split(";").map((e) => e.trim()).filter(Boolean);
  entries.forEach((entry, i) => {
    const bad = (why: string) => new Error(`MCP_HUB_API_KEYS entry ${i + 1}: ${why}`);
    const parts = entry.split(":").map((p) => p.trim());
    if (parts.length !== 3) throw bad("expected name:hash:paths");
    const [name, rawHash, rawPaths] = parts;
    const hash = rawHash.toLowerCase();
    if (!NAME_RE.test(name)) throw bad("invalid key name");
    if (!HASH_RE.test(hash)) throw bad("hash must be 64 hex chars");
    const paths = rawPaths.split(",").map((p) => p.trim());
    if (!paths.every((p) => NAME_RE.test(p))) throw bad("invalid or empty server path");
    if (keys.some((k) => k.name === name)) throw bad("duplicate key name");
    keys.push({ name, hash, paths });
  });
  return keys;
}

export function validateServers(servers: ServersConfig, env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  for (const [name, s] of Object.entries(servers)) {
    if (!NAME_RE.test(name)) problems.push(`server "${name}": invalid name (use a-z, 0-9, -)`);
    if (s.allowedTools.length === 0) problems.push(`server "${name}": allowedTools is empty`);
    for (const v of s.env) {
      if (!env[v]) problems.push(`server "${name}": env var ${v} is not set`);
    }
    if (s.stderrKeep !== undefined) {
      try { new RegExp(s.stderrKeep); } catch { problems.push(`server "${name}": stderrKeep is not a valid pattern`); }
    }
    if (s.healthAuthError !== undefined) {
      if (!s.healthTool) problems.push(`server "${name}": healthAuthError needs healthTool`);
      try { new RegExp(s.healthAuthError); } catch { problems.push(`server "${name}": healthAuthError is not a valid pattern`); }
    }
  }
  return problems;
}
