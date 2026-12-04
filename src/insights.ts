// Insights: what the Sidebar cannot show. Totals, trends, due dates and rework across tasks, never a task list.
// Same formulas as the hub's tools/fleet-metrics.py (T-13004, after Addy Osmani: verification, deciding and cutting are
// the bottleneck, not writing code). Read-only; the primary computes it and pushes it to the cloud with the status.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATA, list, readDoc } from "./core";

export type Metric = { key: "rework" | "decision" | "unverified" | "blocked" | "rounds"; weeks: (number | null)[]; ids: string[] };
export type VerifyGroup = { key: "macos" | "screenshot" | "windows" | "mobile" | "other"; ids: string[]; oldestDays: number };
export type Experiment = { name: string; link: string; metric: string; kill: string; checker: string; state: string; daysLeft: number | null };
export type Rework = { id: string; title: string; at: string; reason: string; kind: "reopen" | "revert" };
export type Insights = { generated: string; metrics: Metric[]; verify: VerifyGroup[]; experiments: Experiment[]; rework: Rework[] };

const DAY = 86400e3;
const UNVERIFIED = /没验证|未验证|还没验证|待验收|没在真|not verified|unverified/i;
const HOST_WAIT = /MacBook|macbook|锁屏|离线|offline|真机|模拟器|simulator|locked/;
const GROUPS: [VerifyGroup["key"], RegExp][] = [
  ["macos", /macOS|MacBook|Mac mini|Mac 上/i],
  ["windows", /Windows/],
  ["mobile", /iOS|iPhone|Android|真机|模拟器|simulator/i],
  ["screenshot", /截图|screenshot|录屏|真实窗口/i],
];

const t = (s?: string) => { const v = Date.parse(s ?? ""); return Number.isFinite(v) ? v : null; };
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

type Task = { id: string; title: string; state: string; source: string; finished: number | null; waitingSince: number | null; waitingOn: string; tail: string };

function readTasks(root: string, since: number): Task[] {
  const out: Task[] = [];
  for (const state of ["done", "waiting", "blocked", "active"]) {
    for (const p of list(join(root, "tasks", state))) {
      // a done task untouched since before the window cannot be in it; skipping it keeps 5000+ files cheap
      if (state === "done") { try { if (statSync(p).mtimeMs < since) continue; } catch { continue; } }
      const { meta, body } = readDoc(p);
      out.push({ id: meta.id ?? "", title: meta.title ?? "", state, source: meta.source ?? "", finished: t(meta.finished), waitingSince: t(meta.waiting_since), waitingOn: meta.waiting_on ?? "", tail: (meta.verification_gap ? `未验证：${meta.verification_gap}\n` : "") + body.slice(-3000) });
    }
  }
  return out;
}

function journalLines(root: string, from: number, to: number): { at: number; line: string }[] {
  const out: { at: number; line: string }[] = [];
  for (let d = from - DAY; d <= to + DAY; d += DAY) {
    const day = new Date(d).toISOString().slice(0, 10), p = join(root, "journal", `${day}.md`);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split("\n")) out.push({ at: Date.parse(`${day}T12:00:00Z`), line });
  }
  return out;
}

/** The experiments ledger: "- name · link · metric · kill date · checker · state", one per line. */
export function parseExperiments(text: string, now = Date.now()): Experiment[] {
  return text.split("\n").filter((l) => /^- /.test(l) && l.includes(" · ")).map((l) => {
    const [name = "", link = "", metric = "", kill = "", checker = "", ...rest] = l.slice(2).split(" · ").map((s) => s.trim());
    const k = t(`${kill}T00:00:00Z`), today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
    return { name, link, metric, kill, checker, state: rest.join(" · ") || "running", daysLeft: k === null || !/^running/.test(rest.join(" · ") || "running") ? null : Math.round((k - today) / DAY) };
  });
}

export function computeInsights(root = DATA, now = Date.now()): Insights {
  const weeks = 4, start = now - weeks * 7 * DAY;
  const tasks = readTasks(root, start - 7 * DAY);
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const lines = journalLines(root, start, now);
  const reopens: { id: string; at: number; reason: string; line: string }[] = [];
  for (const { at, line } of lines) {
    const m = line.match(/(T-[A-Z]?\d+) reopened by owner:?\s*(.*)$/);
    if (m) reopens.push({ id: m[1], at, reason: m[2].trim(), line });
  }
  const decisions = list(join(root, "decisions", "closed")).map((p) => readDoc(p).meta);
  const ledgers = list(join(root, "reviews")).map((p) => readFileSync(p, "utf8"));

  const win = (w: number) => [now - (w + 1) * 7 * DAY, now - w * 7 * DAY] as const; // w=0 is the latest week
  const inWin = (x: number | null, [lo, hi]: readonly [number, number]) => x !== null && x >= lo && x < hi;
  const done = (r: readonly [number, number]) => tasks.filter((x) => x.state === "done" && !x.source.startsWith("routine:") && inWin(x.finished, r));

  const rework = (r: readonly [number, number]) => {
    const ids = new Set(done(r).map((x) => x.id));
    const hit = [...new Set(reopens.filter((o) => ids.has(o.id)).map((o) => o.id))];
    return { v: ids.size ? (hit.length / ids.size) * 100 : null, ids: hit };
  };
  const decision = (r: readonly [number, number]) => median(decisions.filter((d) => !String(d.answered_by ?? "").includes("judge"))
    .flatMap((d) => { const s = t(d.held || d.created), e = t(d.answered); return s !== null && e !== null && inWin(e, r) ? [(e - s) / 3600e3] : []; }));
  const unverified = (r: readonly [number, number]) => tasks.filter((x) => x.state === "done" && inWin(x.finished, r) && UNVERIFIED.test(x.tail)).map((x) => x.id);
  const blocked = ([lo, hi]: readonly [number, number]) => {
    let h = 0; const ids: string[] = [];
    for (const x of tasks) {
      if (x.waitingSince === null || !HOST_WAIT.test(x.waitingOn)) continue;
      const e = Math.min(x.state === "done" ? x.finished ?? now : now, hi), s = Math.max(x.waitingSince, lo);
      if (e > s) { h += (e - s) / 3600e3; ids.push(x.id); }
    }
    return { v: h, ids };
  };
  const rounds = ([lo, hi]: readonly [number, number]) => {
    let over = 0;
    for (const text of ledgers) {
      const heads = new Set<string>(); let hit = false;
      for (const m of text.matchAll(/(\d{4}-\d{2}-\d{2}).*?head[ :]+([0-9a-f]{7})/g)) {
        heads.add(m[2]); const d = Date.parse(`${m[1]}T00:00:00Z`); hit ||= d >= lo && d < hi;
      }
      if (hit && heads.size > 3) over++;
    }
    return over;
  };

  const series = <T,>(f: (r: readonly [number, number]) => T) => Array.from({ length: weeks }, (_, i) => f(win(weeks - 1 - i))); // oldest first
  const rw = series(rework), bl = series(blocked);
  const metrics: Metric[] = [
    { key: "rework", weeks: rw.map((x) => round1(x.v)), ids: rw[weeks - 1].ids },
    { key: "decision", weeks: series(decision).map(round1), ids: [] },
    { key: "unverified", weeks: series((r) => unverified(r).length), ids: unverified(win(0)) },
    { key: "blocked", weeks: bl.map((x) => Math.round(x.v)), ids: bl[weeks - 1].ids },
    { key: "rounds", weeks: series(rounds), ids: [] },
  ];

  // open verification debt: unverified deliveries of the last 14 days, grouped by what the check needs (first match wins)
  const groups = new Map<VerifyGroup["key"], { ids: string[]; oldest: number }>();
  for (const x of tasks) {
    if (x.state !== "done" || x.finished === null || x.finished < now - 14 * DAY || !UNVERIFIED.test(x.tail)) continue;
    const at = x.tail.search(UNVERIFIED), gap = x.tail.slice(Math.max(0, at - 60), at + 400); // around what the summary says is unchecked
    const key = GROUPS.find(([, re]) => re.test(gap))?.[0] ?? "other";
    const g = groups.get(key) ?? { ids: [], oldest: now };
    g.ids.push(x.id); g.oldest = Math.min(g.oldest, x.finished); groups.set(key, g);
  }
  const verify = [...groups].map(([key, g]) => ({ key, ids: g.ids, oldestDays: Math.floor((now - g.oldest) / DAY) }))
    .sort((a, b) => b.ids.length - a.ids.length);

  const expPath = join(root, "memory", "experiments.md");
  const experiments = existsSync(expPath) ? parseExperiments(readFileSync(expPath, "utf8"), now) : [];

  const seen = new Set<string>();
  const reworkList: Rework[] = [];
  for (const o of [...reopens].reverse()) {
    if (o.at < now - 14 * DAY || seen.has(o.id)) continue;
    seen.add(o.id);
    reworkList.push({ id: o.id, title: byId.get(o.id)?.title ?? "", at: new Date(o.at).toISOString().slice(0, 10), reason: o.reason.slice(0, 200), kind: "reopen" });
  }
  for (const { at, line } of [...lines].reverse()) {
    if (at < now - 14 * DAY || !/\b[Rr]evert/.test(line) || !line.includes("✅")) continue;
    const id = line.match(/(T-[A-Z]?\d+)/)?.[1] ?? "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    reworkList.push({ id, title: byId.get(id)?.title ?? "", at: new Date(at).toISOString().slice(0, 10), reason: line.replace(/^.*?✅\s*T-[A-Z]?\d+\s*/, "").slice(0, 200), kind: "revert" });
  }

  return { generated: new Date(now).toISOString(), metrics, verify, experiments, rework: reworkList.slice(0, 30) };
}

let cache: { at: number; value: Insights } | null = null;
/** Cached for 10 minutes: it walks a month of tasks and journal. */
export function insights(): Insights {
  if (!cache || Date.now() - cache.at > 10 * 60_000) cache = { at: Date.now(), value: computeInsights() };
  return cache.value;
}
