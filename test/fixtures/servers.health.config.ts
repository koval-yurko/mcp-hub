import type { ServersConfig } from "../../src/config.ts";

// alpha's health tool reports a rejected session; beta's child script does not exist.
export default {
  alpha: {
    command: process.execPath,
    args: ["test/fixtures/dummy-server.ts", "alpha", "--health-auth-fail"],
    env: [],
    allowedTools: ["echo"],
    healthTool: "health",
    healthAuthError: "^Authentication required",
  },
  beta: { command: process.execPath, args: ["test/fixtures/missing-server.ts"], env: [], allowedTools: ["echo"] },
} satisfies ServersConfig;
