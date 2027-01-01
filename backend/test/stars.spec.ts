import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { P, writeDoc } from "../src/core";
import { starredTasks, starTask } from "../src/stars";
import { status } from "../src/server";

const reset = () => { rmSync(P("stars.json"), { force: true }); rmSync(P("tasks"), { recursive: true, force: true }); };
beforeEach(reset);
afterAll(reset);
const task = (folder: string, id: string, title: string) => writeDoc(P("tasks", folder, `${id}.md`), { id, title, agent: "lead", created: "2026-12-01T00:00:00Z" }, "x");

test("a star stays with its task through every state, and until it is taken back", () => {
  task("active", "T-9001", "ship it");
  expect(starTask("T-9001", true, "2026-12-02T00:00:00Z")).toBe(true);
  expect(starTask("T-9001", true)).toBe(false); // already
  expect(starredTasks()).toMatchObject([{ id: "T-9001", title: "ship it", state: "active" }]);
  rmSync(P("tasks", "active", "T-9001.md"));
  task("done", "T-9001", "ship it");
  expect(starredTasks()[0].state).toBe("done");
  rmSync(P("tasks", "done", "T-9001.md")); // its file is gone: still listed, by the title it had
  expect(starredTasks()).toMatchObject([{ id: "T-9001", title: "ship it", state: undefined }]);
  expect(starTask("T-9001", false)).toBe(true);
  expect(starredTasks()).toEqual([]);
});

test("the newest star comes first, and only real tasks take one", () => {
  task("done", "T-9001", "a");
  task("waiting", "T-J9002", "b");
  starTask("T-9001", true, "2026-12-02T00:00:00Z");
  starTask("T-J9002", true, "2026-12-03T00:00:00Z");
  expect(starredTasks().map((t) => t.id)).toEqual(["T-J9002", "T-9001"]);
  for (const id of ["T-9999", "../tasks/T-9001", "__proto__", "D-0001"]) expect(starTask(id, true)).toBe(false);
});

test("the dashboard lists a starred task that is too old for its own lists", () => {
  for (let i = 0; i < 20; i++) writeDoc(P("tasks", "done", `T-91${String(i).padStart(2, "0")}.md`), { id: `T-91${String(i).padStart(2, "0")}`, title: `t${i}`, finished: `2026-12-02T00:00:${String(i).padStart(2, "0")}Z` }, "x");
  starTask("T-9100", true);
  const s = status();
  expect(s.recent.some((t) => t.id === "T-9100")).toBe(false);
  expect(s.stars.map((t) => t.id)).toEqual(["T-9100"]);
});

test("an unreadable list is never written over", () => {
  task("done", "T-9001", "a");
  writeFileSync(P("stars.json"), "{ broken");
  expect(() => starTask("T-9001", true)).toThrow();
  expect(readFileSync(P("stars.json"), "utf8")).toBe("{ broken");
  expect(starredTasks()).toEqual([]);
  expect(existsSync(P("stars.json"))).toBe(true);
});
