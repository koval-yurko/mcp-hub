import type { ServersConfig } from "../../src/config.ts";

// Test-only config: two dummy servers, so tests never start the real email server.
const dummy = (name: string) => ({
  command: process.execPath,
  args: ["test/fixtures/dummy-server.ts", name],
  env: [],
  allowedTools: ["echo"],
});

export default { alpha: dummy("alpha"), beta: dummy("beta") } satisfies ServersConfig;
