// The completing host queues the task. Only the primary delivers it, including after a daemon restart.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Cfg, hostName, journal, list, now, P, readDoc } from "./core";
import { notifyExternal } from "./notify";

const pending = () => P("notifications", "pending");
const receipts = () => P("notifications", "daily-report");

export function queueDailyReport(id: string, text: string) {
  if (!/^T-[A-Z]*\d+$/.test(id)) throw new Error("invalid daily report task ID");
  mkdirSync(pending(), { recursive: true });
  if (existsSync(join(receipts(), id + ".json"))) return;
  const path = join(pending(), id + ".json");
  try {
    writeFileSync(path, JSON.stringify({ queued: now(), text }), { flag: "wx", flush: true });
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
}

async function webPush(id: string, text: string, cfg: Cfg) {
  if (!cfg.cloud?.url || !cfg.server?.token) return "no cloud hub configured";
  const r = await fetch(cfg.cloud.url.replace(/\/$/, "") + "/api/push/daily-report", {
    method: "POST", headers: { Authorization: `Bearer ${cfg.server.token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30000), body: JSON.stringify({ ref: id, text }),
  });
  if (!r.ok) return `HTTP ${r.status}`;
  return await r.json();
}

export async function deliverDailyReports(cfg: Cfg) {
  for (const path of list(pending(), /\.json$/)) {
    try { await deliverOneReport(path, cfg); }
    catch (e) { console.error(`daily report ${basename(path)}:`, e); }
  }
}

async function deliverOneReport(path: string, cfg: Cfg) {
  const id = basename(path, ".json");
  const done = P("tasks", "done", id + ".md");
  if (!existsSync(done) || readDoc(done).meta.source !== "routine:daily-report") return;
  mkdirSync(receipts(), { recursive: true });
  const receipt = join(receipts(), id + ".json");
  const { queued, text } = JSON.parse(readFileSync(path, "utf8"));
  const attempt = { queued, started: now(), status: "outcome unknown" };
  // Providers such as incoming webhooks have no idempotency key. Claim before I/O:
  // an interrupted attempt stays inspectable and must never be automatically replayed.
  try { writeFileSync(receipt, JSON.stringify(attempt), { flag: "wx", flush: true }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    rmSync(path, { force: true });
    return;
  }
  const [external, push] = await Promise.all([
    notifyExternal(text, cfg), webPush(id, text, cfg).catch(() => "request outcome unknown"),
  ]);
  const n = cfg.notify ?? {};
  const configured = [
    ...(n.ntfy_url ? ["ntfy"] : []),
    ...(n.slack_webhook || (n.slack_channel && n.slack_bot_token) ? ["slack"] : []),
    ...(n.discord_webhook || (n.discord_channel && n.discord_bot_token) ? ["discord"] : []),
  ];
  const unconfirmed = configured.filter(channel => !external.some(ack => ack.startsWith(channel + ":")));
  const result = { ...attempt, status: "finished", finished: now(), external, unconfirmed, webPush: push };
  writeFileSync(receipt + ".tmp", JSON.stringify(result), { flush: true });
  renameSync(receipt + ".tmp", receipt);
  rmSync(path, { force: true });
  journal(hostName(cfg), `${id} daily-report notification: ${JSON.stringify(result)}`);
}
