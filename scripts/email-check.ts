// M2 check: read-only mailbox path through the real app (allowlist + forceArgs).
// Usage: node --env-file=.env scripts/email-check.ts
// Prints only counts, IDs, flags and lengths: never subjects, senders, addresses, bodies or attachment names.
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { hashKey, validateServers } from "../src/config.ts";
import { Upstream } from "../src/upstream.ts";
import { createApp, type Route } from "../src/app.ts";
import servers from "../servers.config.ts";

const config = servers.email;
const problems = validateServers({ email: config }, process.env);
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
const account = process.env.MCP_EMAIL_SERVER_ACCOUNT_NAME!;

class CheckFailed extends Error {}
const check = (ok: boolean, why: string) => { if (!ok) throw new CheckFailed(why); };

// Tool results: structuredContent when present, else the JSON text block.
function data<T>(r: CallToolResult, tool: string): T {
  check(!r.isError, `${tool} returned an error`);
  if (r.structuredContent) return r.structuredContent as T;
  const t = (r.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text;
  check(t !== undefined, `${tool}: no structured or text result`);
  return JSON.parse(t!) as T;
}

type Meta = { emails: Array<{ email_id: string; attachments: string[] }> };
type Content = { emails: Array<{ email_id: string; body: string | null }> };

// server stderr may quote mail data: count it, never print it
let serverWarnings = 0;
const upstream = new Upstream("email", config, { stderrWrite: () => { serverWarnings++; } });
const key = randomBytes(32).toString("hex");
const routes = new Map<string, Route>([
  ["email", { upstream, allowedTools: config.allowedTools, forceArgs: config.forceArgs }],
]);
const server = createApp({ routes, keys: [{ name: "email-check", hash: hashKey(key), paths: ["email"] }], logCall: () => {} });
const client = new Client({ name: "email-check", version: "0" });

let code = 0;
try {
  upstream.start();
  const end = Date.now() + 60_000; // first uvx run may download the package
  while (upstream.state !== "up") {
    check(Date.now() < end, "email server did not start within 60s");
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/email/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;

  // 1. every allowlisted tool exists on the server (checked on the upstream: the hub filters its list)
  const serverTools = (await upstream.listTools()).map((t) => t.name);
  const missing = config.allowedTools.filter((t) => !serverTools.includes(t));
  check(missing.length === 0, `allowlisted tools missing on the server: ${missing.join(", ")}`);
  const { tools } = await client.listTools();
  console.log(`tools: ${tools.length}`);

  // 2. unread messages
  const unread = async (pageSize: number) =>
    data<Meta>(
      await call("list_emails_metadata", { account_name: account, seen: false, page_size: pageSize }),
      "list_emails_metadata",
    ).emails;
  const before = await unread(5);
  console.log(`unread before: ${before.length}`);
  check(before.length > 0, "no unread mail in INBOX: send yourself a test mail first");
  const first = before[0];

  // 3. read it, asking for mark_as_read on purpose: forceArgs must override it
  const content = data<Content>(
    await call("get_emails_content", { account_name: account, email_ids: [first.email_id], mark_as_read: true }),
    "get_emails_content",
  );
  check(content.emails.length === 1, "get_emails_content returned no message");
  console.log(`read: ok, body chars: ${(content.emails[0].body ?? "").length}`);

  // 4. it is still unread (max page, so new mail arriving meanwhile cannot push it off the page)
  const after = await unread(100);
  const stillUnread = after.some((e) => e.email_id === first.email_id);
  console.log(`unread after: ${after.length}`);
  console.log(`still unread: ${stillUnread ? "yes" : "no"} (email_id ${first.email_id})`);
  check(stillUnread, "message was marked as read");

  // 5. attachment, if any
  if (first.attachments.length > 0) {
    const r = await call("get_attachment_content", {
      account_name: account,
      email_id: first.email_id,
      attachment_name: first.attachments[0],
    });
    check(!r.isError, "get_attachment_content returned an error");
    const res = (r.content as Array<{ type: string; resource?: { blob?: string } }>).find((c) => c.type === "resource");
    check(res?.resource?.blob !== undefined, "get_attachment_content: no binary resource");
    console.log(`attachment: ok, bytes: ${Buffer.from(res!.resource!.blob!, "base64").length}`);
  } else {
    console.log("attachment: none");
  }

  // 6. the server itself refuses writes (bypasses the hub allowlist on purpose)
  let blocked: boolean;
  try {
    const r = await upstream.callTool("mark_emails_as_read", { account_name: account, email_ids: [first.email_id] });
    const t = (r.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ?? "";
    // exact 1.20.4 policy text, raised before any IMAP connection
    blocked = r.isError === true && /Mutation class '\w+' is not allowed/.test(t);
  } catch {
    blocked = false; // a thrown error (e.g. server down) proves nothing about the mutation policy
  }
  console.log(`mutation blocked: ${blocked ? "yes" : "no"}`);
  check(blocked, "mark_emails_as_read was not refused with a mutation error");
} catch (e) {
  code = 1;
  // CheckFailed messages are ours; other errors may quote server text, so print only their type
  console.error(`FAIL: ${e instanceof CheckFailed ? e.message : (e as Error).name}`);
} finally {
  console.log(`server warnings: ${serverWarnings}`);
  await client.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await upstream.stop().catch(() => {});
}
process.exit(code);
