import { timingSafeEqual } from "node:crypto";
import { hashKey, type ApiKey } from "./config.ts";

export type AuthResult = { ok: true; keyName: string } | { ok: false; status: 401 | 403 };

export function authenticate(authorization: string | undefined, server: string, keys: ApiKey[]): AuthResult {
  const m = /^\s*bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  if (!m) return { ok: false, status: 401 };
  const presented = Buffer.from(hashKey(m[1]), "hex");
  let match: ApiKey | undefined;
  for (const k of keys) {
    // no early exit: every stored hash is compared
    if (timingSafeEqual(presented, Buffer.from(k.hash, "hex"))) match ??= k;
  }
  if (!match) return { ok: false, status: 401 };
  return match.paths.includes(server) ? { ok: true, keyName: match.name } : { ok: false, status: 403 };
}
