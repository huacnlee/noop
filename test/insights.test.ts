import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeInsights, parseExperiments } from "../src/insights";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86400e3).toISOString().replace(/\.\d+Z$/, "Z");

test("insights: rework, unverified groups, blocked hours, experiments and the rework list", () => {
  const root = mkdtempSync(join(tmpdir(), "insights-"));
  for (const d of ["tasks/done", "tasks/waiting", "journal", "decisions/closed", "memory"]) mkdirSync(join(root, d), { recursive: true });
  const task = (state: string, id: string, meta: Record<string, string>, body = "") =>
    writeFileSync(join(root, "tasks", state, `${id}.md`), `---\nid: ${id}\ntitle: ${id} title\n${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n${body}`);
  task("done", "T-0001", { finished: iso(1), source: "owner@chat" }, "done. 还没验证：macOS 真实窗口没看");
  task("done", "T-0002", { finished: iso(2), source: "owner@chat" }, "all good");
  task("done", "T-0003", { finished: iso(1), source: "routine:x" }, "Windows 上没验证");
  task("waiting", "T-0004", { waiting_since: iso(1), waiting_on: "MacBook 锁屏" });
  writeFileSync(join(root, "journal", `${iso(1).slice(0, 10)}.md`), "- 10:00 `h` 💬 T-0002 reopened by owner: 截图不对\n");
  writeFileSync(join(root, "decisions/closed/D-0001.md"), `---\ncreated: ${iso(1)}\nanswered: ${new Date(NOW - 86400e3 + 2 * 3600e3).toISOString()}\nanswered_by: owner(chat)\n---\n`);
  writeFileSync(join(root, "memory/experiments.md"), "# x\n\n- Sweep · link · 5/week · 2026-12-06 · planner · running\n- Board · #536 · opens · 2026-12-18 · planner · killed 2026-12-04\n");

  const r = computeInsights(root, NOW);
  const m = Object.fromEntries(r.metrics.map((x) => [x.key, x]));
  expect(m.rework.weeks.at(-1)).toBe(50); // 1 of 2 non-routine tasks reopened
  expect(m.rework.ids).toEqual(["T-0002"]);
  expect(m.decision.weeks.at(-1)).toBe(2);
  expect(m.unverified.ids.sort()).toEqual(["T-0001", "T-0003"]);
  expect(m.blocked.weeks.at(-1)).toBe(24);
  expect(r.verify.map((g) => g.key).sort()).toEqual(["macos", "windows"]);
  expect(r.experiments.map((e) => e.daysLeft)).toEqual([2, null]);
  expect(r.rework).toEqual([{ id: "T-0002", title: "T-0002 title", at: iso(1).slice(0, 10), reason: "截图不对", kind: "reopen" }]);
});

test("parseExperiments ignores headings and keeps a state with separators", () => {
  expect(parseExperiments("# h\n- a · b · c · 2026-12-18 · p · kept · evidence", NOW)[0].state).toBe("kept · evidence");
});
