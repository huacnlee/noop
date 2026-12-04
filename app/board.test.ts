import { expect, test } from "nsh/test";
import { board, unverified } from "./board";
import type { Status } from "./hub";

const status = (over: Partial<Status>): Status => ({ tasks: { proposed: 0, inbox: 0, active: 0, blocked: 0, failed: 0, done: 0 }, active: [], recent: [], decisions: [], hosts: [], ...over });

test("open tasks land in one column each", () => {
  const b = board(status({
    active: [{ id: "T-1", title: "run", agent: "lead", started: "2026-12-04T01:00:00Z" }],
    recent: [
      { id: "T-2", title: "queued", agent: "lead", state: "inbox", updated: "2026-12-04T02:00:00Z" },
      { id: "T-3", title: "ci", agent: "lead", state: "parked", updated: "2026-12-04T02:00:00Z" },
      { id: "T-4", title: "card", agent: "lead", state: "blocked", updated: "2026-12-04T02:00:00Z" },
      { id: "T-5", title: "mac", agent: "lead", state: "nohost", needs: "os:macos", updated: "2026-12-04T02:00:00Z" },
    ],
    decisions: [{ id: "D-1", kind: "decision", question: "Merge?", held: false, task: "T-4" }],
  }), Date.parse("2026-12-04T03:00:00Z"));
  expect(b.running.map((c) => c.id)).toEqual(["T-1"]);
  expect(b.queued.map((c) => c.id)).toEqual(["T-2"]);
  expect(b.waiting.map((c) => c.id).sort()).toEqual(["T-3", "T-5"]);
  expect(b.decide).toHaveLength(1);
  expect(b.decide[0]).toMatchObject({ id: "T-4", title: "card", question: "Merge?" });
});

test("a held card is not waiting on the owner", () => {
  const b = board(status({ decisions: [{ id: "D-2", kind: "decision", question: "Later", held: true }] }));
  expect(b.decide).toHaveLength(0);
});

test("only recent finished work with a stated gap needs checking", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  const run = (summary: string) => [{ ts: "", host: "h", cli: "claude", status: "done", summary }];
  const b = board(status({ recent: [
    { id: "T-6", title: "gap", agent: "lead", state: "done", finished: "2026-12-09T00:00:00Z", runs: run("PR 已合并。还没在 macOS 真实窗口看过。") },
    { id: "T-7", title: "ok", agent: "lead", state: "done", finished: "2026-12-09T00:00:00Z", runs: run("Merged, screenshot attached.") },
    { id: "T-8", title: "old", agent: "lead", state: "done", finished: "2026-11-01T00:00:00Z", runs: run("not verified on iOS") },
  ] }), now);
  expect(b.check.map((c) => c.id)).toEqual(["T-6"]);
});

test("gap wording", () => {
  expect(unverified("没验证的：截图是测试程序渲染的")).toBe(true);
  expect(unverified("Windows not yet verified")).toBe(true);
  expect(unverified("测试全过，截图见 PR")).toBe(false);
});
