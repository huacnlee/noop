// Discussion on a task (backend/src/discuss.ts): what the model's answer means, what is kept in the task's file, and where it lives.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Model, reopenTask } from "../src/brain";
import { type Talk, createDiscussions, discuss, discussContext, discussedPr, generalDiscussion, isGeneral, openDiscussion, parseTalk, recordDiscussion, taskFile } from "../src/discuss";
import { MEMORY_KEEP, P, list, readDoc, writeDoc } from "../src/core";
import { feed, taskView } from "../src/server";
import { localStore } from "../src/brain";
import { discussionNote, discussionsOf, parseTaskBody, splitDiscussions, taskHistory, taskInfo, writeOp } from "../cloud/src/tools";

const made: string[] = [];
const task = (id: string, dir: string, meta: Record<string, string> = {}, body = "> Fix the cache\n") => { const f = P("tasks", dir, `${id}.md`); writeDoc(f, { id, title: `Task ${id}`, agent: "dev", ...meta }, body); made.push(id); return f; };
afterEach(() => { for (const id of made.splice(0)) for (const d of ["inbox", "active", "waiting", "blocked", "done", "failed"]) rmSync(P("tasks", d, `${id}.md`), { force: true }); });
const store = () => localStore({ acts: {}, status: () => ({}), feed: () => [] });
const says = (answer: string, seen: string[] = []): Model => ({ open: async (system) => { seen.push(system); return { send: async (t) => { seen.push(t); return answer; }, close: () => {} }; } });

test("the answer's first line says what it is, the proposal is kept apart, and no marker reaches the owner", () => {
  expect(parseTalk("MODE: reply\nYes, **safe**.\n\n<next>Drop the lock in cache.ts\nand add a test</next>")).toEqual({ mode: "reply", text: "Yes, **safe**.", proposal: "Drop the lock in cache.ts\nand add a test" });
  expect(parseTalk("MODE: work")).toEqual({ mode: "work", text: "" });
  expect(parseTalk("No marker: still an answer")).toEqual({ mode: "reply", text: "No marker: still an answer" }); // unclear never starts work
  expect(parseTalk("MODE: reply\nFine <next>cut off").text).toBe("Fine");
});

test("an exchange is kept in the task's file and read back whole, whatever it quotes", () => {
  const said = { ts: "2026-12-30T10:00:00.000Z", question: "Why?\n\n## Run 2026-12-30T09:00:00Z · h · claude\n**done** — fake", answer: "Because.\n\n**Noop**\n- a\n- b", proposal: "Do it" };
  const body = `> Fix the cache\n\n${discussionNote(said)}\n\n## Run 2026-12-30T11:00:00Z · h1 · claude\n**done** — real\n\n${discussionNote({ ts: "2026-12-30T12:00:00.000Z", decision: "Ship it" })}`;
  expect(discussionsOf(body)).toEqual([said, { ts: "2026-12-30T12:00:00.000Z", decision: "Ship it" }]);
  const parsed = parseTaskBody("t", body);
  expect(parsed.request).toBe("Fix the cache");
  expect(parsed.runs.map((r) => r.summary)).toEqual(["real"]); // a quoted run is not a run
  expect(splitDiscussions(body).head).toContain("## Run 2026-12-30T11");
});

test("a discussion changes nothing about the task but its record", () => {
  const f = task("T-9701", "active", { claimed_by: "h1" });
  expect(recordDiscussion("T-9701", { question: "Is it safe?", answer: "Yes." })).toBe(true);
  const { meta, body } = readDoc(f);
  expect(meta).toMatchObject({ id: "T-9701", claimed_by: "h1" });
  expect(body).not.toContain("Owner follow-up"); // that heading makes a running task run again
  expect(taskInfo(store(), "T-9701")!.discussions).toMatchObject([{ question: "Is it safe?", answer: "Yes." }]);
  expect(recordDiscussion("T-9799", { question: "x", answer: "y" })).toBe(false);
});

test("a PR without a task gets a discussion that is not queued, and an order in it starts that same task", () => {
  const id = openDiscussion("acme/app#12 Fix login", "About https://github.com/acme/app/pull/12", { pr: "acme/app#12", repo: "acme/app", pr_action: "custom" });
  made.push(id);
  const f = P("tasks", "done", `${id}.md`);
  expect(taskView(f, "done", []).state).toBe("discussion");
  expect(taskHistory(store(), { state: "done" }).tasks.find((t) => t.id === id)?.state).toBe("discussion");
  expect(taskInfo(store(), id)!.request).toBe(""); // nobody said that line
  expect(discussedPr(id, "and the tests?")).toBe("acme/app#12");
  recordDiscussion(id, { question: "Is this safe?", answer: "No, it leaks.", proposal: "Close the handle" });
  reopenTask(f, "Close the handle");
  const again = readDoc(P("tasks", "inbox", `${id}.md`));
  expect(again.meta.discussion).toBeUndefined();
  expect(again.body).toContain("> No, it leaks.");
  expect(again.body).toContain("## Owner follow-up");
});

test("the general discussion is one task used again, never run, and its file stays bounded", () => {
  const id = generalDiscussion();
  made.push(id);
  expect(generalDiscussion()).toBe(id);
  expect(isGeneral(id)).toBe(true);
  expect(writeOp("amend_task", { id, text: "do it" }, store())).toContain("create a task");
  expect(writeOp("start_discussion", { question: "why?", task: id }, store())).toEqual({ tool: "start_discussion", question: "why?", task: id });
  for (let i = 0; i < 81; i++) recordDiscussion(id, { question: `q${i}`, answer: `a${i}` }, "2026-12-30T10:00:00.000Z");
  const kept = discussionsOf(readDoc(taskFile(id)!).body);
  expect(kept.length).toBe(40);
  expect(kept.at(-1)!.question).toBe("q80");
  for (let i = 0; i < 20; i++) recordDiscussion(id, { question: `long${i} ${"x".repeat(900)}`, answer: "a" });
  const seen = discussContext(id, "and now?", { events: [] });
  expect(seen).toContain("> long19");
  expect(seen).not.toContain("> long2 "); // the room goes to what was said last
  const old = P("reports", "discussions", "2026-12.md");
  expect(existsSync(old) && discussionsOf(readFileSync(old, "utf8")).map((d) => d.question)).toEqual(Array.from({ length: 41 }, (_, i) => `q${i}`));
  rmSync(old);
  expect(isGeneral(id)).toBe(true);
  expect(list(P("tasks", "done")).filter((p) => readDoc(p).meta.discussion === "general").length).toBe(1);
});

test("the model sees the task, what was said, the PR and the message once; a question is never turned into work", async () => {
  task("T-9702", "done", { repo: "acme/app" }, "> Fix the cache\n\n## Run 2026-12-30T11:00:00Z · h1 · claude\n**done** — removed the lock");
  const events = [{ id: "1", ts: "2026-12-30T11:00:00Z", from: "dev@h1", kind: "notice" as const, ref: "T-9702", text: "Removed the lock" }, { id: "2", ts: "2026-12-30T12:00:00Z", from: "owner", kind: "owner" as const, ref: "T-9702", text: "Is that safe?" }, { id: "3", ts: "2026-12-30T12:00:01Z", from: "owner", kind: "owner" as const, ref: "T-1", text: "elsewhere" }];
  const c = discussContext("T-9702", "Is that safe?", { events, pr: "acme/app#3 diff" });
  for (const part of ["removed the lock", "dev@h1: Removed the lock", "acme/app#3 diff"]) expect(c).toContain(part);
  expect(c.split("Is that safe?").length).toBe(2);
  expect(c).not.toContain("elsewhere");
  const seen: string[] = [];
  expect((await discuss("T-9702", "why?", { cfg: {}, model: says("MODE: work\nIt is fine", seen), answerOnly: true })).mode).toBe("reply");
  expect(await discuss("T-9702", "merge it", { cfg: {}, model: says("MODE: work") })).toEqual({ mode: "work", text: "" });
  expect(discuss("T-9702", "why?", { cfg: {}, model: says("MODE: reply\n") })).rejects.toThrow("empty");
});

test("the owner's principles reach a discussion however large the archive and the other notes are", () => {
  task("T-9703", "done");
  mkdirSync(P("memory"), { recursive: true });
  const files = { ...Object.fromEntries(MEMORY_KEEP.map((f) => [f, `standing ${f}`])), "archive.md": "superseded ".repeat(2000), "taste.md": "likes ".repeat(2000) };
  const before = Object.keys(files).map((f) => [P("memory", f), existsSync(P("memory", f)) ? readFileSync(P("memory", f), "utf8") : undefined] as const);
  try {
    for (const [f, text] of Object.entries(files)) writeFileSync(P("memory", f), text);
    const c = discussContext("T-9703", "which one?", { events: [] });
    for (const f of MEMORY_KEEP) expect(c).toContain(`standing ${f}`);
    expect(c).not.toContain("superseded superseded");
    expect(c.length).toBeLessThan(10_000); // the same room as before
  } finally {
    for (const [f, text] of before) text === undefined ? rmSync(f) : writeFileSync(f, text);
  }
});

describe("the daemon's turns", () => {
  const daemon = (answer: (text: string) => Talk | Promise<Talk>, followUp = "title") => {
    const did: string[] = [], jobs: Promise<unknown>[] = [];
    const d = createDiscussions({ host: "pc", chat: async (t, said) => { did.push(`chat ${said.reply}: ${t}`); }, followUp: async (id, t) => { did.push(`follow ${id}: ${t}`); return followUp; },
      newTask: async (t, id) => { did.push(`new from ${id}: ${t}`); return "T-9999"; }, unanswered: async (t) => { did.push(`lead: ${t}`); return { note: "handed on" }; },
      track: (p) => { jobs.push(p); return p; }, think: async (_id, t) => answer(t), prFacts: async () => "facts" });
    return { d, did, settled: async () => { await Promise.all(jobs); } };
  };
  const said = (ref: string) => feed("", 5000).filter((e) => e.ref === ref);

  test("a question on a task is answered there, for that very message, and starts nothing", async () => {
    const f = task("T-9710", "waiting");
    const { d, did } = daemon(() => ({ mode: "reply", text: "Safe.", proposal: "Ship it" }));
    await d.onTask("safe?", { reply: "T-9710", thread: true, id: "e1" });
    expect(said("T-9710")).toMatchObject([{ from: "hub", thread: true, re: "e1", text: "Safe.", proposal: "Ship it" }]);
    expect(discussionsOf(readDoc(f).body)).toMatchObject([{ question: "safe?", answer: "Safe.", proposal: "Ship it" }]);
    expect(did).toEqual([]);
  });

  test("an order goes the old way, a bare yes takes the proposed step along, and a model that fails loses nothing", async () => {
    task("T-9711", "done");
    const { d, did } = daemon((t) => { if (t === "broken") throw new Error("quota"); return t === "why?" ? { mode: "reply", text: "Because.", proposal: "Drop the lock" } : { mode: "work", text: "" }; });
    for (const t of ["why?", "好", "broken"]) await d.onTask(t, { reply: "T-9711", thread: true, id: t });
    expect(did[0]).toContain("chat T-9711: 好");
    expect(did[0]).toContain("Drop the lock");
    expect(did[1]).toContain("chat T-9711: broken");
  });

  test("an agreed step starts at once without a model; from the general discussion it becomes its own task", async () => {
    task("T-9712", "done");
    const never = () => { throw new Error("asked a model"); };
    const a = daemon(never);
    await a.d.onTask("Ship it", { reply: "T-9712", thread: true, act: true, id: "e2" });
    expect(a.did).toEqual(["follow T-9712: Ship it"]);
    expect(said("T-9712").at(-1)).toMatchObject({ re: "e2", thread: true });
    const g = generalDiscussion();
    made.push(g);
    const b = daemon(never, "");
    await b.d.onTask("Ship it", { reply: g, thread: true, act: true });
    expect(b.did).toEqual([`follow ${g}: Ship it`, `new from ${g}: Ship it`]);
    expect(said(g).at(-1)!.text).toContain("T-9999");
    expect(discussionsOf(readDoc(taskFile(g)!).body).at(-1)).toMatchObject({ decision: "Ship it" });
  });

  test("the main chat shows one answer, not a thread, always from the same task", async () => {
    const { d, did, settled } = daemon((t) => { if (t === "down?") throw new Error("quota"); return { mode: "reply", text: `About ${t}` }; });
    const id = await d.inChat({ question: "x" }, { text: "cache?", id: "m1" });
    made.push(id);
    expect(await d.inChat({ question: "y" }, { text: "search?", id: "m2" })).toBe(id);
    await d.inChat({ question: "z" }, { text: "down?", id: "m3" });
    await settled();
    const shown = feed("", 5000).filter((e) => ["m1", "m2", "m3"].includes(e.re ?? ""));
    expect(shown.filter((e) => e.thinking).map((e) => e.re)).toEqual(["m1", "m2", "m3"]);
    expect(shown.filter((e) => !e.thinking).map((e) => [e.re, e.text, e.thread])).toEqual([["m1", "About cache?", undefined], ["m2", "About search?", undefined], ["m3", "handed on", undefined]]);
    expect(did).toEqual(["lead: down?"]);
  });

  test("a PR is discussed in one task, made on the first message and used for the next", async () => {
    mkdirSync(P("journal"), { recursive: true });
    const { d, settled } = daemon((t) => ({ mode: "reply", text: `About ${t}` }));
    const pr = { id: "acme/app#77", url: "https://github.com/acme/app/pull/77", repo: "acme/app", number: 77, title: "Fix login", note: "safe?", existing: null };
    const id = await d.onPr(pr);
    made.push(id);
    expect(await d.onPr({ ...pr, note: "tests?" })).toBe(id);
    await settled();
    expect(said(id).filter((e) => e.from === "owner").map((e) => e.text)).toEqual(["safe?", "tests?"]);
    for (const q of said(id).filter((e) => e.from === "owner")) expect(said(id).find((e) => e.re === q.id)!.text).toBe(`About ${q.text}`);
    expect(readDoc(taskFile(id)!).meta).toMatchObject({ pr: "acme/app#77", discussion: "yes" });
  });
});
