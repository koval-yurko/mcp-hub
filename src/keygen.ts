import { randomBytes } from "node:crypto";
import { hashKey, NAME_RE } from "./config.ts";

const [name, pathsArg] = process.argv.slice(2);
const paths = (pathsArg ?? "").split(",");
if (!name || !NAME_RE.test(name) || !paths.every((p) => NAME_RE.test(p))) {
  console.error("Usage: npm run keygen -- <name> <path1,path2>  (names match [a-z0-9-]+)");
  process.exit(1);
}
const key = randomBytes(32).toString("base64url");
console.log(`Key (shown once): ${key}`);
console.log(`MCP_HUB_API_KEYS entry: ${name}:${hashKey(key)}:${paths.join(",")}`);
console.log("The plain key is not stored; save it now.");
