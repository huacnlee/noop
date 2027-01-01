import { describe, expect, test } from "nsh/test";
import { awaitingAnswer, openProposal, settleThinking } from "../src/state/discuss";
import { sentAt, taskConversation, type TaskInfo, type HubEvent } from "../src/state/hub";

test("task request, intervening results and follow-ups share chronological order", () => {
  const task: TaskInfo = { id: "T-1004", title: "Thread", agent: "lead", created: "2026-11-08T01:00:00Z", request: "Original request", runs: [
    { ts: "2026-11-08T02:00:00Z", host: "linux", cli: "codex", status: "waiting", summary: "First result" },
    { ts: "2026-11-09T02:00:00Z", host: "linux", cli: "codex", status: "done", summary: "Final result" },
  ] };
  const events: HubEvent[] = [{ id: "followup", ts: "2026-11-09T09:00:00+08:00", from: "owner", kind: "owner", text: "Follow-up" },
    { id: "final", ts: "2026-11-09T02:00:00Z", from: "lead", kind: "notice", text: "Final result" }];
  expect(taskConversation(task, events).map((e) => e.text)).toEqual(["Original request", "First result", "Follow-up", "Final result"]);
  expect(events).toHaveLength(2);
});

test("shows a request's attached images as media, not host paths", () => {
  const request = "Images do not show\n\nAttached images from the owner (absolute paths on the primary host; open them to see; a .md is a long text the owner pasted, already included above):\n- /home/u/.noop/attachments/k/1796-a-image.png\n- /home/u/.noop/attachments/k/1797-b-image.png";
  const [e] = taskConversation({ id: "T-1", title: "t", agent: "lead", request, created: "2026-12-04T00:00:00Z" } as TaskInfo, []);
  expect(e.text).toBe("Images do not show");
  expect(e.attachments).toEqual(["/media/1796-a-image.png", "/media/1797-b-image.png"]);
});

test("a waiting notice already carrying a run's summary is not shown twice", () => {
  const task: TaskInfo = { id: "T-1005", title: "Parked", agent: "lead", created: "2026-11-08T01:00:00Z", runs: [
    { ts: "2026-11-08T02:00:00Z", host: "linux", cli: "codex", status: "waiting", summary: "Still reviewing" },
  ] };
  // what notify() posts for a parked run: the summary, then the waiting line; non-chat tasks also get the title first
  const events: HubEvent[] = [{ id: "notice", ts: "2026-11-08T02:00:01Z", from: "lead@linux", kind: "notice", ref: "T-1005", text: "Still reviewing\n等待: 下一轮评审" },
    { id: "titled", ts: "2026-11-08T03:00:00Z", from: "lead@linux", kind: "notice", ref: "T-1005", text: "Parked\nStill reviewing\n等待: 下一轮评审" }];
  expect(taskConversation(task, events).map((e) => e.id)).toEqual(["notice", "titled"]);
});

test("a message sent now sorts after everything shown, though the device's clock is behind", () => {
  const now = Date.parse("2026-12-23T01:00:00.000Z");
  expect(sentAt([], now)).toBe("2026-12-23T01:00:00.000Z");
  expect(sentAt([{ ts: "2026-12-23T00:59:00.000Z" }], now)).toBe("2026-12-23T01:00:00.000Z");
  expect(sentAt([{ ts: "2026-12-23T01:01:30.000Z" }, { ts: "bad" }], now)).toBe("2026-12-23T01:01:30.001Z");
});

test("what was discussed comes back from the task's file once the feed has dropped it, and only then", () => {
  const task: TaskInfo = { id: "T-1006", title: "Cache", agent: "dev", created: "2026-12-30T01:00:00Z", discussions: [
    { ts: "2026-12-30T02:00:00Z", question: "Is it safe?", answer: "Yes.", proposal: "Ship it" }, { ts: "2026-12-30T03:00:00Z", decision: "Ship it with a test" }] };
  expect(taskConversation(task, []).map((e) => [e.from, e.text, !!e.act])).toEqual([["owner", "Is it safe?", false], ["hub", "Yes.", false], ["owner", "Ship it with a test", true]]);
  const live: HubEvent[] = [{ id: "q", ts: "2026-12-30T01:59:00Z", from: "owner", kind: "owner", ref: "T-1006", thread: true, text: "Is it safe?" }, { id: "a", ts: "2026-12-30T02:00:00Z", from: "hub", kind: "notice", ref: "T-1006", thread: true, re: "q", text: "Yes." }];
  expect(taskConversation(task, live).map((e) => e.id)).toEqual(["q", "a", "talk:T-1006:1:q"]);
});

describe("waiting for an answer", () => {
  const at = (s: number) => new Date(Date.parse("2026-12-30T10:00:00Z") + s * 1000).toISOString();
  const now = Date.parse(at(60));
  const ask = (id: string, s: number): HubEvent => ({ id, ts: at(s), from: "owner", kind: "owner", ref: "T-1", thread: true, text: id });
  const reply = (re: string | undefined, s: number, more: Partial<HubEvent> = {}): HubEvent => ({ id: `r${s}`, ts: at(s), from: "hub", kind: "notice", ref: "T-1", thread: true, text: "ok", ...(re ? { re } : {}), ...more });

  test("lasts until that very message is answered, or for a while", () => {
    expect(awaitingAnswer([ask("a", 0)], now)?.id).toBe("a");
    expect(awaitingAnswer([ask("a", 0), ask("b", 5), reply("a", 9)], now)?.id).toBe("b"); // the first answer does not end the second wait
    expect(awaitingAnswer([ask("a", 0), reply("a", 9)], now)).toBe(undefined);
    expect(awaitingAnswer([ask("a", 0), reply(undefined, 9)], now)).toBe(undefined); // an older hub names no message
    expect(awaitingAnswer([ask("a", 0)], now + 6 * 60_000)).toBe(undefined);
    expect(awaitingAnswer([ask("a", 0)], now, "T-2")).toBe(undefined);
    // asked in the main chat: the task's file brings the question back under another id than the answer names
    const task: TaskInfo = { id: "T-1", title: "", agent: "lead", discussions: [{ ts: at(9), question: "why?", answer: "ok" }] };
    expect(awaitingAnswer(taskConversation(task, [reply("main-chat-event", 9, { thread: undefined })]), now)).toBe(undefined);
  });

  test("a proposed step can be taken until the owner says something else", () => {
    const p = reply("a", 9, { proposal: "Do it" });
    expect(openProposal([ask("a", 0), p])?.id).toBe("r9");
    expect(openProposal([ask("a", 0), p, ask("b", 20)])).toBe(undefined);
  });

  test("the thinking mark in the main chat gives way to its answer", () => {
    const mark: HubEvent = { ...reply("a", 1, { thinking: true }), id: "mark", thread: undefined };
    expect(settleThinking([mark], now).length).toBe(1);
    expect(settleThinking([mark, reply("a", 9)], now).map((e) => e.id)).toEqual(["r9"]);
    expect(settleThinking([mark], now + 6 * 60_000)).toEqual([]);
  });
});
