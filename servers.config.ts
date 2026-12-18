import type { ServersConfig } from "./src/config.ts";

// M1: two dummy servers. M3 and M4 replace them with the real ones.
const dummy = (name: string) => ({
  command: process.execPath,
  args: ["test/fixtures/dummy-server.ts", name],
  env: [],
  allowedTools: ["echo"],
});

export default { alpha: dummy("alpha"), beta: dummy("beta") } satisfies ServersConfig;
