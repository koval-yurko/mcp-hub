import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface ServiceOpts { user: string; home: string; repo: string; node: string }

const LABEL = "com.kovalchuk.mcp-hub";
const PLIST = `/Library/LaunchDaemons/${LABEL}.plist`;
const NEWSYSLOG = "/etc/newsyslog.d/mcp-hub.conf";
const logDir = (o: ServiceOpts) => `${o.home}/Library/Logs/mcp-hub`;
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function plistXml(o: ServiceOpts): string {
  const log = `${logDir(o)}/mcp-hub.log`;
  const str = (k: string, v: string, pad = "\t") => `${pad}<key>${k}</key>\n${pad}<string>${esc(v)}</string>\n`;
  const args = [o.node, "--env-file=.env", "src/main.ts"].map((a) => `\t\t<string>${esc(a)}</string>\n`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${str("Label", LABEL)}${str("UserName", o.user)}${str("GroupName", "staff")}\t<key>ProgramArguments</key>
\t<array>
${args}\t</array>
${str("WorkingDirectory", o.repo)}\t<key>EnvironmentVariables</key>
\t<dict>
${str("HOME", o.home, "\t\t")}${str("PATH", `${dirname(o.node)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, "\t\t")}${str("PID_FILE", `${logDir(o)}/mcp-hub.pid`, "\t\t")}\t</dict>
${str("StandardOutPath", log)}${str("StandardErrorPath", log)}\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>30</integer>
</dict>
</plist>
`;
}

export function newsyslogConf(o: ServiceOpts): string {
  const dir = logDir(o);
  if (/\s/.test(dir)) throw new Error("log path must not contain spaces");
  return `${dir}/mcp-hub.log  ${o.user}:staff  600  7  5120  *  J  ${dir}/mcp-hub.pid  15\n`;
}

export function isNotLoaded(status: number | null, stderr: string): boolean {
  return status === 3 || /Could not find service|No such process/.test(stderr);
}

function bootout() {
  try {
    execFileSync("launchctl", ["bootout", `system/${LABEL}`], { stdio: "pipe" });
  } catch (e) {
    const { status, stderr } = e as { status: number | null; stderr?: Buffer | string };
    const text = String(stderr ?? "").trim();
    if (!isNotLoaded(status, text)) throw new Error(`launchctl bootout failed: ${text || (e as Error).message}`);
  }
}

function installFile(path: string, content: string, lint: boolean) {
  const tmp = `${path}.tmp`;
  try {
    writeFileSync(tmp, content);
    if (lint) execFileSync("plutil", ["-lint", tmp], { stdio: "inherit" });
    execFileSync("chown", ["root:wheel", tmp]);
    chmodSync(tmp, 0o644);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd !== "install" && cmd !== "uninstall") {
    console.error('Usage: sudo "$(command -v node)" scripts/service.ts install|uninstall');
    process.exit(2);
  }
  const user = process.env.SUDO_USER;
  if (process.getuid?.() !== 0 || !user) {
    console.error("run with sudo");
    process.exit(1);
  }
  if (user === "root") {
    console.error("run with sudo from your own user account");
    process.exit(1);
  }
  try {
    const o: ServiceOpts = { user, home: `/Users/${user}`, repo: fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""), node: process.execPath };
    if (cmd === "install") {
      mkdirSync(logDir(o), { recursive: true });
      execFileSync("chown", [`${user}:staff`, logDir(o)]);
      chmodSync(logDir(o), 0o700);
      installFile(PLIST, plistXml(o), true);
      installFile(NEWSYSLOG, newsyslogConf(o), false);
      bootout();
      for (let i = 1; ; i++) { // bootstrap can fail with status 5 while launchd unloads
        try { execFileSync("launchctl", ["bootstrap", "system", PLIST], { stdio: "inherit" }); break; }
        catch (e) { if (i >= 3) throw e; execFileSync("sleep", ["1"]); }
      }
      console.log("installed; check: curl -s http://127.0.0.1:8787/healthz");
    } else {
      bootout();
      rmSync(PLIST, { force: true });
      rmSync(NEWSYSLOG, { force: true });
      console.log("uninstalled; logs kept");
    }
  } catch (e) {
    console.error(`service: ${(e as Error).message}`);
    process.exit(1);
  }
}
