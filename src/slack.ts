// Optional Slack watch, modelled on openvigil (github.com/genkin-he/openvigil).
//
// No AI runs while Slack is quiet. The primary holds one push connection to Slack and writes the messages that concern
// the owner to a local spool; only then does it start one task for a batch of them. The agent never talks to Slack
// itself: it reads threads with `noop slack thread` and asks `noop slack reply`, and the rules in `checkReply` decide
// in code whether that reply may go out.
//
// Two ways to connect, both push (no polling):
// - Socket Mode (default, official): the owner creates a Slack app from docs/slack.md's manifest and gives Noop its
//   app-level token (xapp-, connections:write) and the owner's user token (xoxp-). Noop opens the websocket itself;
//   no public URL, no extra tool.
// - slackctl (github.com/Cluas/slackctl, what openvigil uses): `slackctl listen` holds Slack's real-time websocket
//   with the owner's own Slack sign-in (`slackctl auth import-desktop`), no Slack app needed; reads and posts then go
//   through `slackctl` too. Used when no tokens are configured and `slackctl` is on PATH.
// Posts never go through a Slack connector of Claude/Codex (the official Slack MCP appends its own footer to every
// message); `noop slack reply` sends the text as given, plus `[slack] signature`.
//
// Config, machine-local in noop.toml (or config.toml); tokens may come from NOOP_SLACK_APP_TOKEN / NOOP_SLACK_USER_TOKEN:
//   [slack]
//   app_token = "xapp-…"           # Socket Mode
//   user_token = "xoxp-…"          # reads threads and posts as the owner
//   bin = "slackctl"               # without tokens: listens, reads threads and posts as the owner
//   stream = "slackctl listen"     # without tokens: the listener command (slackctl listen's JSON Lines)
//   signature = "— sent by Noop for the owner"   # appended to every reply; "" for none
//   channels = ["C01", "D02"]      # where automatic replies may go; empty = DMs only
//   daily_limit = 10               # automatic replies per day
//   batch_seconds = 60             # how often to look for waiting messages

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cfg, HOME_DIR, journal, newTask, P, readDoc } from "./core";

export type SlackEvent = { channel: string; ts: string; thread: string; user: string; dm: boolean; mention: boolean; self: boolean; text: string };

/** One line of `slackctl listen`: a message event, a control line (`_connected`, `_auth_error`, …), or null for
 *  anything else (other event types, edits and deletions, bot posts, garbage). */
export function fromListen(line: string): SlackEvent | { control: string; error?: string } | null {
  let d: any;
  try { d = JSON.parse(line); } catch { return null; }
  if (typeof d?.type === "string" && d.type.startsWith("_")) return { control: d.type, error: d.error };
  if (d?.type !== "message" || !d.user || !d.channel || !d.ts || d.bot_id) return null;
  if (d.subtype && d.subtype !== "thread_broadcast" && d.subtype !== "file_share") return null;
  return { channel: d.channel, ts: d.ts, thread: d.thread_ts || d.ts, user: d.user, dm: !!d.is_dm, mention: !!d.is_mention, self: !!d.from_self, text: String(d.text ?? "") };
}

/** The default signature on Noop's replies. */
export const MARK = "— sent by Noop for the owner";
export const signature = (cfg: Cfg): string => cfg.slack?.signature ?? MARK;

/** Whether a message is one Noop posted: it posts as the owner, so its own ts list (and the default mark) tell. */
export const isOurs = (s: SlackState, m: { ts: string; text: string }) => (s.ours ?? []).includes(m.ts) || m.text.includes(MARK);

/** What reaches the owner: DMs, @mentions, and new messages in threads the owner already spoke in. Never the owner's
 *  own messages, never Noop's. */
export function concernsOwner(e: SlackEvent, ownerThreads: Set<string>): boolean {
  if (e.self || e.text.includes(MARK)) return false; // Noop's replies are the owner's messages too (self)
  return e.dm || e.mention || ownerThreads.has(key(e));
}

export const key = (e: { channel: string; thread: string }) => `${e.channel}:${e.thread}`;

// ------------------------------------------------------------------ local state (never synced: it holds message text)
export const slackDir = () => join(HOME_DIR, "slack");
const SPOOL = () => join(slackDir(), "spool.jsonl");
const STATE = () => join(slackDir(), "state.json");

export type SlackState = {
  /** lines of the spool already handed to a task */
  acked: number;
  /** threads seen per key: the task that took them, and whether Noop already replied */
  threads: Record<string, { task?: string; replied?: string; owner?: boolean }>;
  /** automatic replies per day, "YYYY-MM-DD" → count */
  sent: Record<string, number>;
  task?: string;
  /** ts of the messages Noop posted (as the owner), so they are never taken for the owner's own replies */
  ours?: string[];
};

export function readState(): SlackState {
  try { return { acked: 0, threads: {}, sent: {}, ...JSON.parse(readFileSync(STATE(), "utf8")) }; }
  catch { return { acked: 0, threads: {}, sent: {} }; }
}
export function writeState(s: SlackState) {
  mkdirSync(slackDir(), { recursive: true });
  const keys = Object.keys(s.threads);
  for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete s.threads[k];
  writeFileSync(STATE(), JSON.stringify(s, null, 2));
}

/** Writes the event to disk before anything else happens to it, so a crash or restart never loses a message. */
export function spool(e: SlackEvent, s: SlackState) {
  mkdirSync(slackDir(), { recursive: true });
  appendFileSync(SPOOL(), JSON.stringify(e) + "\n");
  s.threads[key(e)] ??= {};
}

function pending(s: SlackState): { events: SlackEvent[]; total: number } {
  if (!existsSync(SPOOL())) return { events: [], total: 0 };
  const lines = readFileSync(SPOOL(), "utf8").split("\n").filter(Boolean);
  return { events: lines.slice(s.acked).map((l) => JSON.parse(l)), total: lines.length };
}

const OPEN = ["inbox", "proposed", "active", "waiting", "blocked"];
const taskOpen = (id?: string) => !!id && OPEN.some((d) => existsSync(P("tasks", d, `${id}.md`)));

/** Hands the spooled events to one task, unless the previous batch's task is still open (it is told about them when
 *  it finishes, as the next batch). Acknowledges the lines only after the task file exists. */
export function flush(cfg: Cfg, host: string): string | null {
  const s = readState();
  if (taskOpen(s.task)) return null;
  const { events, total } = pending(s);
  if (!events.length) return null;
  const id = newTask(`Slack：${events.length} 条消息待看`, batchBody(events, cfg), { agent: "lead", source: "routine:slack-watch", priority: "normal", extra: { origin: "owner" } });
  for (const e of events) s.threads[key(e)] = { ...s.threads[key(e)], task: id };
  s.acked = total; s.task = id;
  writeState(s);
  journal(host, `💬 Slack: ${events.length} new message(s) → ${id}`);
  return id;
}

export function batchBody(events: SlackEvent[], cfg: Cfg): string {
  const rows = events.map((e) => `- ${e.channel} thread=${e.thread} ts=${e.ts} from=${e.user}${e.dm ? " (DM)" : ""}${e.mention ? " (@owner)" : ""}: ${e.text.slice(0, 300)}`);
  return `New Slack messages that concern the owner (the listener already filtered out the owner's and Noop's own messages):

${rows.join("\n")}

Read each thread with \`noop slack thread --channel <channel> --thread <thread>\` (read-only). Never post to Slack any other way (no Slack connector or MCP — it appends its own footer —, no slackctl, no API calls): every reply goes through \`noop slack reply\`, which checks it in code and refuses what is not allowed.

For each thread decide:
- Nothing to do (FYI, chatter, already answered by the owner) → skip it.
- Answerable from facts you checked (state of a PR, issue, release, task, CI run; where a document is) or covered by an owner precedent in decisions/closed or memory, with no commitment on the owner's behalf → \`noop slack reply --channel <c> --thread <t> --kind fact|precedent --evidence "<link or D-/T- id you checked>" --text "<reply in the thread's language>"\`.
- Anything else (approval, opinion, date, money, access, people, anything you are unsure about) → return needs_decision for the most important one: who asked, link, what they need, the facts you checked, your analysis. Options "A: <drafted reply>" (recommended), "B: <alternative>" if real, "C: 不回复，我自己处理". When resumed with the answer, send it with \`noop slack reply --channel <c> --thread <t> --decision <D-id> --text "<chosen reply or the owner's wording>"\`; for C send nothing.

If \`noop slack reply\` refuses, do not work around it: put the thread on a card instead. Return done with one line, e.g. "Slack: 4 messages, 1 answered, 3 skipped".`;
}

// ------------------------------------------------------------------ the code gate for replies
const COMMIT_RE = new RegExp([
  // agreeing, promising or deciding for the owner
  "同意", "答应", "批准", "没问题", "可以的", "我会", "保证", "承诺", "我来", "安排", "定了",
  "\\bI(?:'ll| will)\\b", "\\bwe(?:'ll| will)\\b", "\\bapprov", "\\bagree", "\\bpromise", "\\bcommit to\\b", "\\bsounds good\\b", "\\bdeal\\b",
  // dates and deadlines
  "明天", "后天", "下周", "周[一二三四五六日天]前?", "\\d+\\s*月\\s*\\d+\\s*[日号]", "\\btomorrow\\b", "\\bnext (?:week|month)\\b", "\\bby (?:mon|tues|wednes|thurs|fri|satur|sun)day\\b", "\\bdeadline\\b",
  // money
  "[$¥￥€]\\s*\\d", "\\d+\\s*(?:元|块|万|美元|USD|RMB|CNY)",
].join("|"), "i");

export type ReplyReq = { channel: string; thread: string; text: string; kind?: string; evidence?: string; decision?: string };

/** Returns why the reply may not be sent, or null when it may. Pure, so the rules are tested directly. */
export function checkReply(r: ReplyReq, s: SlackState, cfg: Cfg, today: string, decision?: { answer?: string; task?: string }): string | null {
  const t = s.threads[`${r.channel}:${r.thread}`];
  if (!t) return "this thread did not come in through the Slack listener; Noop only replies where it was asked";
  if (t.replied) return `Noop already replied in this thread (${t.replied}); one reply per thread`;
  if (t.owner) return "the owner already replied in this thread";
  if (!r.text.trim()) return "empty reply";
  if (r.decision) {
    // the owner chose this reply on a card: only the card's own task may send it
    if (!decision?.answer) return `${r.decision} has no owner answer yet`;
    if (decision.task && t.task && decision.task !== t.task) return `${r.decision} belongs to another task`;
    if (/^C\b/i.test(decision.answer.trim())) return "the owner chose not to reply";
    return null;
  }
  if (r.kind !== "fact" && r.kind !== "precedent") return "only facts and decided precedents are answered automatically; put this on a card";
  if (!/https?:\/\/|\b[DT]-[A-Z]?\d+\b|#\d+/.test(r.evidence ?? "")) return "--evidence must name what you checked (a link, a D-/T- id or #number)";
  const allowed: string[] = cfg.slack?.channels ?? [];
  if (!r.channel.startsWith("D") && !allowed.includes(r.channel)) return `channel ${r.channel} is not in [slack] channels; automatic replies go to DMs and listed channels only`;
  const m = r.text.match(COMMIT_RE);
  if (m) return `the reply commits the owner ("${m[0]}"); put it on a card`;
  const limit = Number(cfg.slack?.daily_limit ?? 10);
  if ((s.sent[today] ?? 0) >= limit) return `daily limit of ${limit} automatic replies reached`;
  return null;
}

type Msg = { ts: string; user: string; text: string };

// ------------------------------------------------------------------ talking to Slack
const API = "https://slack.com/api";

export function slackTokens(cfg: Cfg): { app?: string; user?: string } {
  return { app: process.env.NOOP_SLACK_APP_TOKEN || cfg.slack?.app_token, user: process.env.NOOP_SLACK_USER_TOKEN || cfg.slack?.user_token };
}

/** One Web API call, form-encoded (every method accepts that; read methods do not take JSON). */
export async function slackApi(token: string, method: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v));
  const r = await fetch(`${API}/${method}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body });
  const j = await r.json() as any;
  if (!j.ok) throw new Error(`slack ${method}: ${j.error ?? r.status}`);
  return j;
}

async function slackctl(cfg: Cfg, args: string[]): Promise<string> {
  const p = Bun.spawn([cfg.slack?.bin ?? "slackctl", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`slackctl ${args.slice(0, 2).join(" ")}: ${err.trim().slice(0, 300)}`);
  return out;
}

/** Who the owner is, a thread's messages, and posting in a thread: through the owner's user token when configured,
 *  else through slackctl. */
function client(cfg: Cfg) {
  const user = slackTokens(cfg).user;
  if (user) return {
    self: async () => (await slackApi(user, "auth.test")).user_id as string,
    thread: async (channel: string, ts: string): Promise<Msg[]> =>
      ((await slackApi(user, "conversations.replies", { channel, ts, limit: 200 })).messages ?? []).map((m: any) => ({ ts: m.ts, user: m.user ?? m.bot_id ?? "", text: m.text ?? "" })),
    send: async (channel: string, text: string, thread: string) => (await slackApi(user, "chat.postMessage", { channel, text, thread_ts: thread })).ts as string,
  };
  return {
    self: async () => JSON.parse(await slackctl(cfg, ["auth", "test"])).user_id as string,
    thread: async (channel: string, ts: string) => JSON.parse(await slackctl(cfg, ["message", "list", channel, "--thread-ts", ts, "--limit", "200"])) as Msg[],
    send: async (channel: string, text: string, thread: string) => { const o = JSON.parse(await slackctl(cfg, ["message", "send", channel, text, "--thread-ts", thread])); return (o.ts ?? o.message?.ts ?? "?") as string; },
  };
}

/** `noop slack thread`: read-only, for the agent deciding what to do. */
export async function threadCmd(cfg: Cfg, channel: string, thread: string): Promise<string> {
  const msgs = await client(cfg).thread(channel, thread);
  return msgs.map((m) => `${m.ts} ${m.user}: ${m.text}`).join("\n");
}

/** `noop slack reply`: the only way an agent posts to Slack. */
export async function replyCmd(cfg: Cfg, r: ReplyReq, host: string): Promise<string> {
  const s = readState();
  const today = new Date().toISOString().slice(0, 10);
  let decision: { answer?: string; task?: string } | undefined;
  if (r.decision) {
    const f = P("decisions", "closed", `${r.decision}.md`);
    decision = existsSync(f) ? (({ meta }) => ({ answer: meta.answer, task: meta.task }))(readDoc(f)) : {};
  }
  const t = s.threads[`${r.channel}:${r.thread}`];
  // re-read the thread right before sending: if the owner answered meanwhile, Noop stays quiet
  const c = client(cfg);
  if (t) {
    const self = await c.self();
    const msgs = await c.thread(r.channel, r.thread);
    if (msgs.some((m) => m.user === self && !isOurs(s, m))) { t.owner = true; writeState(s); }
  }
  const why = checkReply(r, s, cfg, today, decision);
  if (why) { journal(host, `🚫 Slack reply refused in ${r.channel}:${r.thread}: ${why}`); throw new Error(`refused: ${why}`); }
  const sig = signature(cfg).trim();
  const ts = await c.send(r.channel, sig ? `${r.text.trim()}\n\n${sig}` : r.text.trim(), r.thread);
  s.ours = [...(s.ours ?? []), ts].slice(-500);
  s.threads[`${r.channel}:${r.thread}`] = { ...s.threads[`${r.channel}:${r.thread}`], replied: ts };
  if (!r.decision) s.sent[today] = (s.sent[today] ?? 0) + 1;
  writeState(s);
  journal(host, `💬 Slack reply sent in ${r.channel}:${r.thread}${r.decision ? ` (${r.decision})` : ` (${r.kind})`}`);
  return ts;
}

// ------------------------------------------------------------------ the listener
/** A Socket Mode `message` event as the watch sees it; edits, deletions, joins and bot messages are not messages. */
export function fromSocket(ev: any, self: string): SlackEvent | null {
  if (ev?.type !== "message" || !ev.user || !ev.channel || !ev.ts) return null;
  if (ev.subtype && ev.subtype !== "thread_broadcast" && ev.subtype !== "file_share") return null;
  const text = String(ev.text ?? "");
  return { channel: ev.channel, ts: ev.ts, thread: ev.thread_ts ?? ev.ts, user: ev.user, dm: ev.channel_type === "im", mention: text.includes(`<@${self}>`), self: ev.user === self, text };
}

/** One Socket Mode connection, until Slack or `stop` closes it. Every envelope is acknowledged only after `onEvent`
 *  returned, i.e. after the message is on disk; an unacknowledged one is redelivered by Slack. */
export function socketOnce(url: string, self: string, onEvent: (e: SlackEvent) => void): { done: Promise<string>; stop: () => void } {
  const ws = new WebSocket(url);
  const done = new Promise<string>((resolve) => {
    ws.onmessage = (m) => {
      let d: any;
      try { d = JSON.parse(String(m.data)); } catch { return; }
      if (d.type === "disconnect") return ws.close();
      if (!d.envelope_id) return;
      if (d.type === "events_api") { const e = fromSocket(d.payload?.event, self); if (e) onEvent(e); }
      ws.send(JSON.stringify({ envelope_id: d.envelope_id }));
    };
    ws.onerror = () => ws.close();
    ws.onclose = (e) => resolve(`closed ${e.code}${e.reason ? ` ${e.reason}` : ""}`);
  });
  return { done, stop: () => ws.close() };
}

/** Keeps the push connection up on the primary (reconnects with backoff) and starts a task per batch. Off without
 *  [slack], or when neither Socket Mode tokens nor a listener command are there. */
export function startSlack(cfg: Cfg, host: string, hub: (fn: () => void) => Promise<unknown>): (() => void) | undefined {
  const sc = cfg.slack;
  const tok = slackTokens(cfg);
  if (!sc || sc.enabled === false) return;
  const socket = !!(tok.app && tok.user);
  if (!socket && !(sc.stream || Bun.which(sc.bin ?? "slackctl"))) return;
  const batchMs = Number(sc.batch_seconds ?? 60) * 1000;
  let stopped = false, authFailed = false, stopConn: (() => void) | undefined;
  // a cheap file check; it starts a task only when lines are waiting and the previous batch's task is closed
  const timer = setInterval(() => void hub(() => flush(cfg, host)).catch((e) => journal(host, `⚠️ Slack batch: ${e}`)), batchMs);
  const seen = new Set<string>(); // Slack redelivers an envelope it did not see acknowledged in time
  const onEvent = (e: SlackEvent) => {
    const id = `${e.channel}:${e.ts}`;
    if (seen.has(id)) return;
    seen.add(id); if (seen.size > 5000) seen.delete(seen.values().next().value!);
    const s = readState();
    if (e.self && !isOurs(s, e)) { // the owner spoke: remember the thread, and that it is handled
      s.threads[key(e)] = { ...s.threads[key(e)], owner: true }; writeState(s); return;
    }
    const mine = new Set(Object.entries(s.threads).filter(([, v]) => v.owner || v.replied).map(([k]) => k));
    if (!concernsOwner(e, mine)) return;
    spool(e, s); writeState(s);
  };
  const connect = async (): Promise<string> => {
    if (socket) {
      const self = (await slackApi(tok.user!, "auth.test")).user_id as string;
      const { url } = await slackApi(tok.app!, "apps.connections.open");
      const c = socketOnce(url, self, onEvent);
      stopConn = c.stop;
      return c.done;
    }
    // slackctl reconnects by itself; it exits only on bad credentials (_auth_error) or an unsupported workspace
    const proc = Bun.spawn(["/bin/bash", "-c", sc.stream ?? `${sc.bin ?? "slackctl"} listen`], { stdout: "pipe", stderr: "ignore" });
    stopConn = () => proc.kill();
    let buf = "", last = "";
    const dec = new TextDecoder();
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const e = fromListen(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (e && "control" in e) { if (e.control === "_auth_error" || e.control === "_connect_error") last = `${e.control}: ${e.error ?? ""}`; }
        else if (e) onEvent(e);
      }
    }
    const code = await proc.exited;
    if (last.startsWith("_connect_error")) { stopped = true; return `stopped, Slack refused the listener (${last}); see docs/slack.md`; }
    if (last.startsWith("_auth_error")) { authFailed = true; return `${last}; run \`slackctl auth import-desktop\` on this machine`; }
    return `exited ${code}`;
  };
  (async () => {
    let backoff = 1000;
    while (!stopped) {
      const started = Date.now();
      const why = await connect().catch((e) => String((e as Error).message ?? e));
      if (stopped) { if (why.startsWith("stopped")) journal(host, `⚠️ Slack listener ${why}`); break; }
      if (Date.now() - started > 60_000) backoff = 1000;
      // bad credentials do not heal in seconds: retry every 10 minutes instead of hammering Slack
      const wait = authFailed ? 600_000 : backoff;
      authFailed = false;
      journal(host, `⚠️ Slack ${socket ? "connection" : "listener"} ${why}; reconnecting in ${wait / 1000}s`);
      await Bun.sleep(wait);
      backoff = Math.min(backoff * 2, 60_000);
    }
  })();
  return () => { stopped = true; stopConn?.(); clearInterval(timer); };
}
