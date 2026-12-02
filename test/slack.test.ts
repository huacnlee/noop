import { expect, test } from "bun:test";
import { batchBody, checkReply, concernsOwner, MARK, parseEvent, type SlackState } from "../src/slack";

const st = (threads: SlackState["threads"] = {}, sent: Record<string, number> = {}): SlackState => ({ acked: 0, threads, sent });
const cfg = { slack: { channels: ["C1"], daily_limit: 2 } };
const today = "2026-12-02";

test("parses openvigil's event line; a top-level message is its own thread", () => {
  expect(parseEvent("SLACK D9:171.1 thread=- user=U2 dm=1 mention=0 self=0 | hi | there")).toEqual(
    { channel: "D9", ts: "171.1", thread: "171.1", user: "U2", dm: true, mention: false, self: false, text: "hi | there" });
  expect(parseEvent("SLACK C1:2.2 thread=1.1 user=U2 dm=0 mention=1 self=0 | @me")?.thread).toBe("1.1");
  expect(parseEvent("garbage")).toBeNull();
});

test("only DMs, mentions and the owner's threads reach the spool; never the owner's or Noop's own lines", () => {
  const e = parseEvent("SLACK C1:2.2 thread=1.1 user=U2 dm=0 mention=0 self=0 | fyi")!;
  expect(concernsOwner(e, new Set())).toBe(false);
  expect(concernsOwner(e, new Set(["C1:1.1"]))).toBe(true);
  expect(concernsOwner({ ...e, mention: true }, new Set())).toBe(true);
  expect(concernsOwner({ ...e, dm: true, self: true }, new Set())).toBe(false);
  expect(concernsOwner({ ...e, dm: true, text: `ok\n\n${MARK}` }, new Set())).toBe(false);
});

test("automatic replies: facts and precedents with evidence, in an allowed place, without commitments", () => {
  const s = st({ "C1:1.1": { task: "T-1" }, "C2:1.1": {}, "D5:1.1": {} });
  const ok = { channel: "C1", thread: "1.1", text: "PR #12 merged this morning.", kind: "fact", evidence: "https://github.com/o/r/pull/12" };
  expect(checkReply(ok, s, cfg, today)).toBeNull();
  expect(checkReply({ ...ok, channel: "D5" }, s, cfg, today)).toBeNull(); // DMs are allowed
  expect(checkReply({ ...ok, channel: "C2" }, s, cfg, today)).toContain("not in [slack] channels");
  expect(checkReply({ ...ok, thread: "9.9" }, s, cfg, today)).toContain("did not come in");
  expect(checkReply({ ...ok, kind: "opinion" }, s, cfg, today)).toContain("card");
  expect(checkReply({ ...ok, evidence: "I looked" }, s, cfg, today)).toContain("--evidence");
  for (const t of ["没问题，下周给你", "I'll send it tomorrow", "同意", "报价 ¥ 3000", "12月5日前完成", "Sounds good"])
    expect(checkReply({ ...ok, text: t }, s, cfg, today)).toContain("commits the owner");
  expect(checkReply(ok, st({ "C1:1.1": { replied: "2.0" } }), cfg, today)).toContain("one reply per thread");
  expect(checkReply(ok, st({ "C1:1.1": { owner: true } }), cfg, today)).toContain("owner already replied");
  expect(checkReply(ok, st({ "C1:1.1": {} }, { [today]: 2 }), cfg, today)).toContain("daily limit");
});

test("a reply the owner chose on a card goes out only after the answer, from that card's task, unless C", () => {
  const s = st({ "C2:1.1": { task: "T-1" } }); // C2 is not allowlisted: an owner-approved reply may still go there
  const r = { channel: "C2", thread: "1.1", text: "Yes, ship it on Friday.", decision: "D-1" };
  expect(checkReply(r, s, cfg, today, {})).toContain("no owner answer");
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-2" })).toContain("another task");
  expect(checkReply(r, s, cfg, today, { answer: "C: 不回复" })).toContain("chose not to reply");
  expect(checkReply(r, s, cfg, today, { answer: "A", task: "T-1" })).toBeNull();
});

test("the batch task tells the agent to post only through noop slack reply", () => {
  const b = batchBody([parseEvent("SLACK D9:1.1 thread=- user=U2 dm=1 mention=0 self=0 | when is the release?")!], {});
  expect(b).toContain("noop slack reply");
  expect(b).toContain("D9 thread=1.1");
  expect(b).toContain("Never post with slackctl yourself");
});
