import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNotLoaded, newsyslogConf, plistXml } from "../scripts/service.ts";

const o = { user: "koval", home: "/Users/koval", repo: "/Users/koval/dev/mcp-hub", node: "/Users/koval/.nvm/versions/node/v24.19.0/bin/node" };
test("plist has the label, user, program, working dir, logs and restart keys", () => {
  const x = plistXml(o);
  for (const s of ["<string>com.kovalchuk.mcp-hub</string>", "<key>UserName</key>\n\t<string>koval</string>",
    `<string>${o.node}</string>`, "<string>--env-file=.env</string>", "<string>src/main.ts</string>",
    "<string>/Users/koval/Library/Logs/mcp-hub/mcp-hub.log</string>", "<key>KeepAlive</key>\n\t<true/>",
    "<key>ThrottleInterval</key>\n\t<integer>30</integer>"]) assert.ok(x.includes(s), s);
});
test("plist PATH has the node dir and /opt/homebrew/bin", () => {
  assert.match(plistXml(o), /<string>\/Users\/koval\/\.nvm\/versions\/node\/v24\.19\.0\/bin:\/opt\/homebrew\/bin:/);
});
test("values are XML-escaped and the plist passes plutil -lint", () => {
  const x = plistXml({ ...o, repo: "/Users/koval/a & b <c>" });
  assert.ok(x.includes("/Users/koval/a &amp; b &lt;c&gt;"));
  const file = join(mkdtempSync(join(tmpdir(), "svc-")), "t.plist");
  writeFileSync(file, x);
  execFileSync("plutil", ["-lint", file]);
});
test("newsyslog rule rotates at 5 MB, keeps 7, signals 15 to the pid file", () => {
  assert.equal(newsyslogConf(o).trim().split(/\s+/).join(" "),
    "/Users/koval/Library/Logs/mcp-hub/mcp-hub.log koval:staff 600 7 5120 * J /Users/koval/Library/Logs/mcp-hub/mcp-hub.pid 15");
  assert.throws(() => newsyslogConf({ ...o, home: "/Users/a b" }), /spaces/);
});
test("isNotLoaded ignores only the not-loaded case", () => {
  assert.equal(isNotLoaded(3, ""), true);
  assert.equal(isNotLoaded(5, "Could not find service"), true);
  assert.equal(isNotLoaded(5, "Input/output error"), false);
});
