// Optional Slack watch, modelled on openvigil (github.com/genkin-he/openvigil).
//
// No AI runs while Slack is quiet. A long-running listener command (by default the `slackctl` CLI, which holds the
// owner's own Slack session on this machine; Noop stores no Slack token) prints one line per message. The primary
// keeps it running, writes the lines that concern the owner to a local spool, and only then starts one task for a
// batch of them. The agent never talks to Slack itself: it asks `noop slack reply`, and the rules in `checkReply`
// decide in code whether that reply may go out.
//
// Config, machine-local in noop.toml (or config.toml):
//   [slack]
//   self_dm = "D0123"              # the owner's DM with themselves; decision cards are mirrored there (optional)
//   stream = "slackctl stream"     # listener command; one line per message in the format below
//   bin = "slackctl"               # posts and reads threads as the owner
//   channels = ["C01", "D02"]      # where automatic replies may go; empty = DMs only
//   daily_limit = 10               # automatic replies per day
//   batch_seconds = 60             # wait this long after the first new line before starting a task
//
// Event line (openvigil's format):
//   SLACK <channel>:<ts> thread=<thread_ts|-> user=<id> dm=<0|1> mention=<0|1> self=<0|1> | <snippet>
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cfg, HOME_DIR, journal, newTask, P, readDoc } from "./core";

export type SlackEvent = { channel: string; ts: string; thread: string; user: string; dm: boolean; mention: boolean; self: boolean; text: string };

const LINE = /^SLACK (\S+):(\S+) thread=(\S+) user=(\S+) dm=([01]) mention=([01]) self=([01]) \| ?(.*)$/;

export function parseEvent(line: string): SlackEvent | null {
  const m = line.trim().match(LINE);
  if (!m) return null;
  return { channel: m[1], ts: m[2], thread: m[3] === "-" ? m[2] : m[3], user: m[4], dm: m[5] === "1", mention: m[6] === "1", self: m[7] === "1", text: m[8] };
}

/** Lines start with this mark when Noop itself posted them; the watch must never act on its own messages. */
export const MARK = "— sent by Noop for the owner";

/** What reaches the owner: DMs, @mentions, and new messages in threads the owner already spoke in. Never the owner's
 *  own messages, never Noop's. */
export function concernsOwner(e: SlackEvent, ownerThreads: Set<string>): boolean {
  if (e.self || e.text.includes(MARK)) return false;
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
  const bin = cfg.slack?.bin ?? "slackctl";
  return `New Slack messages that concern the owner (the listener already filtered out the owner's and Noop's own messages):

${rows.join("\n")}

Read each thread with \`${bin} message list <channel> --thread-ts <thread> --limit 50\` (read-only). Never post with ${bin} yourself: every reply goes through \`noop slack reply\`, which checks it in code and refuses what is not allowed.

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

async function slackctl(cfg: Cfg, args: string[]): Promise<string> {
  const p = Bun.spawn([cfg.slack?.bin ?? "slackctl", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`slackctl ${args.slice(0, 2).join(" ")}: ${err.trim().slice(0, 300)}`);
  return out;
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
  if (t) {
    const self = JSON.parse(await slackctl(cfg, ["auth", "test"])).user_id as string;
    const msgs = JSON.parse(await slackctl(cfg, ["message", "list", r.channel, "--thread-ts", r.thread, "--limit", "200"])) as Msg[];
    if (msgs.some((m) => m.user === self && !m.text.includes(MARK))) { t.owner = true; writeState(s); }
  }
  const why = checkReply(r, s, cfg, today, decision);
  if (why) { journal(host, `🚫 Slack reply refused in ${r.channel}:${r.thread}: ${why}`); throw new Error(`refused: ${why}`); }
  const out = JSON.parse(await slackctl(cfg, ["message", "send", r.channel, `${r.text.trim()}\n\n${MARK}`, "--thread-ts", r.thread]));
  const ts = out.ts ?? out.message?.ts ?? "?";
  s.threads[`${r.channel}:${r.thread}`] = { ...s.threads[`${r.channel}:${r.thread}`], replied: ts };
  if (!r.decision) s.sent[today] = (s.sent[today] ?? 0) + 1;
  writeState(s);
  journal(host, `💬 Slack reply sent in ${r.channel}:${r.thread}${r.decision ? ` (${r.decision})` : ` (${r.kind})`}`);
  return ts;
}

// ------------------------------------------------------------------ the listener
/** Keeps the listener running on the primary (restarts with backoff) and starts a task per batch. Off without [slack]. */
export function startSlack(cfg: Cfg, host: string, hub: (fn: () => void) => Promise<unknown>): (() => void) | undefined {
  const sc = cfg.slack;
  if (!sc || sc.enabled === false || !(sc.stream || Bun.which(sc.bin ?? "slackctl"))) return;
  const command = sc.stream ?? `${sc.bin ?? "slackctl"} stream`;
  const batchMs = Number(sc.batch_seconds ?? 60) * 1000;
  let stopped = false, proc: ReturnType<typeof Bun.spawn> | undefined;
  // a cheap file check; it starts a task only when lines are waiting and the previous batch's task is closed
  const timer = setInterval(() => void hub(() => flush(cfg, host)).catch((e) => journal(host, `⚠️ Slack batch: ${e}`)), batchMs);
  const onLine = (line: string) => {
    const e = parseEvent(line);
    if (!e) return;
    const s = readState();
    if (e.self && !e.text.includes(MARK)) { // the owner spoke: remember the thread, and that it is handled
      s.threads[key(e)] = { ...s.threads[key(e)], owner: true }; writeState(s); return;
    }
    const mine = new Set(Object.entries(s.threads).filter(([, v]) => v.owner || v.replied).map(([k]) => k));
    if (!concernsOwner(e, mine)) return;
    spool(e, s); writeState(s);
  };
  (async () => {
    let backoff = 1000;
    while (!stopped) {
      const started = Date.now();
      proc = Bun.spawn(["/bin/bash", "-c", command], { stdout: "pipe", stderr: "ignore" });
      let buf = "";
      const dec = new TextDecoder();
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      }
      const code = await proc.exited;
      if (stopped) break;
      if (Date.now() - started > 60_000) backoff = 1000;
      journal(host, `⚠️ Slack listener exited (${code}); restarting in ${backoff / 1000}s`);
      await Bun.sleep(backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
  })();
  return () => { stopped = true; proc?.kill(); clearInterval(timer); };
}
