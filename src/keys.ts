import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashKey, NAME_RE, parseApiKeys, type ApiKey } from "./config.ts";

const LINE = /^MCP_HUB_API_KEYS=(.*)$/m;

function readKeys(envText: string): ApiKey[] {
  return parseApiKeys(envText.match(LINE)?.[1].trim().replace(/^["']|["']$/g, ""));
}

function writeKeys(envText: string, keys: ApiKey[]): string {
  const line = `MCP_HUB_API_KEYS=${keys.map((k) => `${k.name}:${k.hash}:${k.paths.join(",")}`).join(";")}`;
  if (LINE.test(envText)) return envText.replace(LINE, () => line);
  return `${envText}${envText === "" || envText.endsWith("\n") ? "" : "\n"}${line}\n`;
}

export function addKey(envText: string, name: string, paths: string[], key: string): string {
  if (!NAME_RE.test(name)) throw new Error(`invalid key name "${name}" (use a-z, 0-9 and -)`);
  if (paths.length === 0 || !paths.every((p) => NAME_RE.test(p))) throw new Error("invalid or empty server path");
  const keys = readKeys(envText);
  if (keys.some((k) => k.name === name)) throw new Error(`a key named "${name}" already exists`);
  return writeKeys(envText, [...keys, { name, hash: hashKey(key), paths }]);
}

export function removeKey(envText: string, name: string): string {
  const keys = readKeys(envText);
  if (!keys.some((k) => k.name === name)) throw new Error(`no key named "${name}"`);
  return writeKeys(envText, keys.filter((k) => k.name !== name));
}

export function listKeys(envText: string): { name: string; paths: string[] }[] {
  return readKeys(envText).map(({ name, paths }) => ({ name, paths }));
}

if (import.meta.main) {
  const envPath = fileURLToPath(new URL("../.env", import.meta.url));
  const [cmd, name, pathsArg] = process.argv.slice(2);
  const usage = "Usage: npm run keys -- add <name> <path1,path2> | remove <name> | list";
  try {
    if (!existsSync(envPath)) throw new Error(".env not found: copy .env.example to .env first");
    const text = readFileSync(envPath, "utf8");
    const save = (next: string) => {
      const tmp = `${envPath}.${process.pid}.tmp`;
      writeFileSync(tmp, next, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, envPath);
    };
    if (cmd === "list" && !name) {
      const keys = listKeys(text);
      if (keys.length === 0) console.log("no keys");
      for (const k of keys) console.log(`${k.name}  ${k.paths.join(",")}`);
    } else if (cmd === "add" && name && pathsArg) {
      const key = randomBytes(32).toString("base64url");
      save(addKey(text, name, pathsArg.split(","), key));
      console.log(`Added "${name}" for ${pathsArg}. Restart the app to use it.`);
      console.log(`Key (shown once, not saved anywhere): ${key}`);
      console.log("Paste it into Claude or the agent now.");
    } else if (cmd === "remove" && name && !pathsArg) {
      save(removeKey(text, name));
      console.log(`Removed "${name}". Restart the app to revoke it.`);
    } else {
      console.error(usage);
      process.exit(2);
    }
  } catch (e) {
    console.error(`keys: ${(e as Error).message}`);
    process.exit(1);
  }
}
