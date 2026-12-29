// Whether the owner is using this Mac right now. Agents run at Background priority, but what they start through a system
// service does not: an iOS simulator boots outside the daemon's process tree and competes with the app in front of the
// owner (T-17829: load 9 → 240 within a minute of `simctl boot`). The resource governor holds back while the owner is there.
import type { Cfg } from "./core";

const PRESENT_MS = 10 * 60_000, CACHE_MS = 30_000;

/** Milliseconds since the last keyboard, mouse or trackpad input, from `ioreg` output; null when it is not there. */
export function idleMsFrom(out: string): number | null {
  const ns = out.match(/"HIDIdleTime" = (\d+)/)?.[1];
  return ns ? Math.floor(Number(ns) / 1e6) : null;
}

let last: { at: number; idleMs: number | null } | null = null;
function idleMs(): number | null {
  if (last && Date.now() - last.at < CACHE_MS) return last.idleMs;
  let ms: number | null = null;
  try {
    ms = idleMsFrom(Bun.spawnSync(["/usr/sbin/ioreg", "-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"], { timeout: 5_000 }).stdout.toString());
  } catch { /* unknown */ }
  last = { at: Date.now(), idleMs: ms };
  return ms;
}

/** Input within the last ten minutes, on a Mac not marked `[host] unattended = true`. False where it cannot be told. */
export function ownerActive(cfg: Cfg, platform = process.platform, idle = idleMs): boolean {
  if (platform !== "darwin" || cfg.host?.unattended === true) return false;
  const ms = idle();
  return ms != null && ms < PRESENT_MS;
}
