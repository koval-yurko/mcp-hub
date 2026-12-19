import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { NAME_RE } from "../src/config.ts";
import { esc, isNotLoaded } from "./service.ts";

export type Failures = Record<string, string>;

const LABEL = "com.kovalchuk.mcp-hub-notify";
const HEALTH = "http://127.0.0.1:8787/healthz";
const STATE = `${homedir()}/Library/Application Support/mcp-hub/notify-state.json`;
const PLIST = `${homedir()}/Library/LaunchAgents/${LABEL}.plist`;

export function failuresFrom(body: unknown): Failures {
  const out: Failures = {};
  const servers = (body as { servers?: unknown } | null)?.servers;
  if (!servers || typeof servers !== "object") return out;
  for (const [name, s] of Object.entries(servers)) {
    const { status, reason } = (s ?? {}) as { status?: unknown; reason?: unknown };
    if (status === "down" && typeof reason === "string" && reason !== "starting" && NAME_RE.test(name) && /^[a-z_]+$/.test(reason)) out[name] = reason;
  }
  return out;
}

export function newFailures(prev: Failures, now: Failures): string[] {
  return Object.entries(now).filter(([n, r]) => prev[n] !== r).map(([n, r]) => `${n}: ${r}`);
}

export function nextState(prev: Failures, body: unknown): { notify: string[]; state: Failures } {
  if (body === undefined) return { notify: newFailures(prev, { "mcp-hub": "unreachable" }), state: { ...prev, "mcp-hub": "unreachable" } };
  const now = failuresFrom(body);
  const starting = Object.entries(prev).filter(([n]) => (body as { servers?: Record<string, { reason?: unknown }> } | null)?.servers?.[n]?.reason === "starting");
  return { notify: newFailures(prev, now), state: { ...Object.fromEntries(starting), ...now } };
}

export function agentPlistXml(o: { home: string; repo: string; node: string }): string {
  const log = `${o.home}/Library/Logs/mcp-hub/notify.log`;
  const str = (k: string, v: string) => `\t<key>${k}</key>\n\t<string>${esc(v)}</string>\n`;
  const args = [o.node, "scripts/notify.ts"].map((a) => `\t\t<string>${esc(a)}</string>\n`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${str("Label", LABEL)}\t<key>ProgramArguments</key>
\t<array>
${args}\t</array>
${str("WorkingDirectory", o.repo)}\t<key>RunAtLoad</key>
\t<true/>
\t<key>StartInterval</key>
\t<integer>300</integer>
${str("StandardOutPath", log)}${str("StandardErrorPath", log)}</dict>
</plist>
`;
}

async function check() {
  let body: unknown;
  try {
    body = await (await fetch(HEALTH, { signal: AbortSignal.timeout(5000) })).json();
  } catch {
    body = undefined;
  }
  let prev: Failures = {};
  try { prev = JSON.parse(readFileSync(STATE, "utf8")); } catch { /* missing or invalid: no prior failures */ }
  const { notify, state } = nextState(prev, body);
  for (const msg of notify) {
    try {
      execFileSync("osascript", ["-e", `display notification "${msg}" with title "mcp-hub"`]);
      console.log(`notified: ${msg}`);
    } catch (e) {
      console.error(`notify failed: ${(e as Error).message}`);
    }
  }
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(state));
}

function bootout(uid: number) {
  try {
    execFileSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "pipe" });
  } catch (e) {
    const { status, stderr } = e as { status: number | null; stderr?: Buffer | string };
    const text = String(stderr ?? "").trim();
    if (!isNotLoaded(status, text)) throw new Error(`launchctl bootout failed: ${text || (e as Error).message}`);
  }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd !== undefined && cmd !== "install" && cmd !== "uninstall") {
    console.error("Usage: node scripts/notify.ts [install|uninstall]");
    process.exit(2);
  }
  const uid = process.getuid?.() ?? 0;
  if (cmd && uid === 0) {
    console.error("run without sudo");
    process.exit(1);
  }
  try {
    if (!cmd) await check();
    else if (cmd === "install") {
      const tmp = `${PLIST}.tmp`;
      mkdirSync(dirname(PLIST), { recursive: true });
      mkdirSync(`${homedir()}/Library/Logs/mcp-hub`, { recursive: true });
      try {
        writeFileSync(tmp, agentPlistXml({ home: homedir(), repo: fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""), node: process.execPath }));
        execFileSync("plutil", ["-lint", tmp], { stdio: "inherit" });
        renameSync(tmp, PLIST);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
      bootout(uid);
      execFileSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST], { stdio: "inherit" });
      console.log("installed; check: tail ~/Library/Logs/mcp-hub/notify.log");
    } else {
      bootout(uid);
      rmSync(PLIST, { force: true });
      rmSync(STATE, { force: true });
      console.log("uninstalled");
    }
  } catch (e) {
    console.error(`notify: ${(e as Error).message}`);
    process.exit(1);
  }
}
