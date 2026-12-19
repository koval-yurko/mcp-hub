import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServersConfig } from "./src/config.ts";

export default {
  // mcp-email-server, read-only. Safety settings live here, not in .env (PRD 7.1).
  email: {
    command: "uvx",
    // The launcher makes IMAP use AUTHENTICATE PLAIN: ukr.net drops LOGIN (see the script).
    args: ["--from", "mcp-email-server==1.20.4", "python", fileURLToPath(new URL("scripts/mcp-email-server-auth-plain.py", import.meta.url)), "stdio"],
    env: [
      "MCP_EMAIL_SERVER_ACCOUNT_NAME",
      "MCP_EMAIL_SERVER_FULL_NAME",
      "MCP_EMAIL_SERVER_EMAIL_ADDRESS",
      "MCP_EMAIL_SERVER_USER_NAME",
      "MCP_EMAIL_SERVER_PASSWORD",
      "MCP_EMAIL_SERVER_IMAP_HOST",
      "MCP_EMAIL_SERVER_IMAP_PORT",
      "MCP_EMAIL_SERVER_IMAP_SSL",
    ],
    fixedEnv: {
      MCP_EMAIL_SERVER_ALLOWED_MUTATIONS: "",
      MCP_EMAIL_SERVER_ACCOUNT_ALLOWED_MUTATIONS: "",
      MCP_EMAIL_SERVER_ENABLE_ATTACHMENT_CONTENT: "true",
      MCP_EMAIL_SERVER_ENABLE_ATTACHMENT_DOWNLOAD: "false",
      MCP_EMAIL_SERVER_ALLOW_PROTOCOL_COMMANDS: "false",
      MCP_EMAIL_SERVER_LOG_LEVEL: "WARNING",
      MCP_EMAIL_SERVER_CONFIG_PATH: join(tmpdir(), "mcp-hub/mcp-email-server/config.toml"),
    },
    forceArgs: { get_emails_content: { mark_as_read: false } },
    allowedTools: [
      "list_available_accounts",
      "list_mailboxes",
      "list_email_tags",
      "list_emails_metadata",
      "get_emails_content",
      "get_attachment_content",
    ],
    stderrKeep: "WARNING|ERROR|CRITICAL",
  },
  // medium-reader-mcp, read-only, pinned build in vendor/ (npm run vendor:medium). PRD 7.2.
  medium: {
    command: process.execPath,
    args: [fileURLToPath(new URL("vendor/medium-reader-mcp/dist/cli.js", import.meta.url))],
    env: ["MEDIUM_SID", "MEDIUM_UID"],
    fixedEnv: {
      MEDIUM_READER_HOME: join(homedir(), "mcp-hub-data/medium-reader"),
      MEDIUM_READER_RATE: "30/min",
      MEDIUM_READER_CLASSIFIER: "off",
    },
    allowedTools: ["auth_status", "get_feed", "read_post", "get_recent_posts", "search_posts", "list_following", "list_reading_lists", "get_list", "get_reading_history"],
    healthTool: "auth_status",
    healthAuthError: "^Authentication required", // medium-reader-mcp prefixes AuthError results with this
  },
  // mcp-server-time (official MCP reference server), added by config only to prove FR-9 (PRD M6).
  time: {
    command: "uvx",
    args: ["mcp-server-time==2026.12.18", "--local-timezone", "Europe/Kyiv"],
    env: [],
    allowedTools: ["get_current_time", "convert_time"], // get_time_ago stays blocked: proves FR-4 on a config-only server
  },
} satisfies ServersConfig;
