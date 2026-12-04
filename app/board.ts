// The Board: every open task as one column per stage, so where work is piling up (waiting on the owner, on a machine,
// on CI, or shipped but never checked) is visible at a glance instead of read out of the sidebar's lists.
import type { Status, TaskInfo } from "./hub";

export type BoardColumn = "decide" | "running" | "waiting" | "queued" | "check";
export type BoardCard = { id: string; title: string; agent?: string; state: string; at?: string; question?: string; why?: string };
export type Board = Record<BoardColumn, BoardCard[]>;

export const BOARD_COLUMNS: BoardColumn[] = ["decide", "running", "waiting", "queued", "check"];

/**
 * A finished run that says what it did not check ("没在真实窗口看过", "not verified on macOS") is shipped but unproven:
 * inventory to verify, not done work.
 */
const UNVERIFIED = /(还?没(有)?(在|做|跑|看|验证|测|截图|实测)|未验证|未实测|没验证|没截图|验证缺口|unverified|not (yet )?(been )?(verified|tested|checked)|verification gap)/i;

export function unverified(summary: string | undefined): boolean {
  return !!summary && UNVERIFIED.test(summary);
}

const lastRun = (t: TaskInfo) => t.runs?.[t.runs.length - 1];

/** Group the status into board columns, newest first in each; finished tasks only count when their last run left a gap. */
export function board(s: Status | null, now = Date.now(), checkDays = 7): Board {
  const out: Board = { decide: [], running: [], waiting: [], queued: [], check: [] };
  if (!s) return out;
  const card = (t: TaskInfo, extra: Partial<BoardCard> = {}): BoardCard =>
    ({ id: t.id, title: t.title, agent: t.agent, state: t.state ?? "", at: t.updated ?? t.started ?? t.created, ...extra });
  const seen = new Set<string>();
  for (const t of s.active) { out.running.push(card(t, { state: "active", at: t.started })); seen.add(t.id); }
  const byTask = new Map((s.decisions ?? []).filter((d) => !d.held && d.task).map((d) => [d.task!, d]));
  for (const d of s.decisions ?? []) {
    if (d.held || (d.task && seen.has(d.task))) continue; // a running task, or a second card on one task: shown once
    const t = d.task ? [...s.active, ...(s.recent ?? [])].find((x) => x.id === d.task) : undefined;
    out.decide.push({ id: d.task ?? d.id, title: t?.title ?? d.question ?? d.id, agent: t?.agent, state: "blocked", at: t?.updated, question: d.question });
    if (d.task) seen.add(d.task);
  }
  const cutoff = now - checkDays * 86_400_000;
  for (const t of s.recent ?? []) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const st = t.state ?? "";
    if (st === "blocked") { if (!byTask.has(t.id)) out.decide.push(card(t)); }
    else if (st === "inbox") out.queued.push(card(t));
    else if (st === "waiting" || st === "parked" || st === "nohost") out.waiting.push(card(t, { why: st === "nohost" ? t.needs : undefined }));
    else if (st === "done") {
      const run = lastRun(t);
      const at = t.finished ?? t.updated;
      if (unverified(run?.summary) && (!at || Date.parse(at) >= cutoff)) out.check.push(card(t, { at }));
    }
  }
  const newest = (a: BoardCard, b: BoardCard) => (b.at ?? "").localeCompare(a.at ?? "");
  for (const k of BOARD_COLUMNS) out[k].sort(newest);
  return out;
}
