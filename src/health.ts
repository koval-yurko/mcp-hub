import type { Route } from "./app.ts";
import { UpstreamUnavailableError, type Upstream } from "./upstream.ts";

export type HealthReason = "auth" | "check_failed";
export const HEALTH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export async function checkHealth(upstream: Upstream, tool: string, authError?: string): Promise<HealthReason | undefined> {
  try {
    const res = await upstream.callTool(tool, {});
    if (!res.isError) return undefined;
    const text = (res.content as Array<{ type: string; text?: string }>).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    return authError && new RegExp(authError).test(text) ? "auth" : "check_failed";
  } catch (e) {
    if (e instanceof UpstreamUnavailableError) throw e;
    return "check_failed"; // includes the SDK request timeout
  }
}

export function startHealthChecks(
  name: string,
  route: Route,
  check: { tool: string; authError?: string },
  opts: { intervalMs?: number; failedIntervalMs?: number; retryMs?: number; warn?: (line: string) => void } = {},
): () => void {
  const { intervalMs = HEALTH_INTERVAL_MS, failedIntervalMs = 30 * 60 * 1000, retryMs = 5000, warn = console.error } = opts;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const next = (ms: number) => {
    if (!stopped) timer = setTimeout(run, ms);
  };
  const run = async () => {
    if (route.upstream.state !== "up") return next(retryMs);
    let reason: HealthReason | undefined;
    try {
      reason = await checkHealth(route.upstream, check.tool, check.authError);
    } catch {
      return next(retryMs);
    }
    if (stopped) return;
    const before = route.health;
    route.health = reason;
    if (reason && reason !== before) warn(`[health] ${name}: ${check.tool} failed (${reason})`);
    else if (!reason && before && before !== "starting") warn(`[health] ${name}: ok`);
    next(reason ? failedIntervalMs : intervalMs);
  };
  route.health ??= "starting"; // /healthz shows starting until the first result
  next(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
