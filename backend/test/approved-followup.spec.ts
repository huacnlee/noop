// An owner's approval stays with the task whose card was answered. A task that hands an approved step to a followup must
// know that beforehand, and so must the followup: its command is refused on every machine (T-18052 → T-J1225).
import { expect, test } from "bun:test";
import { moveTarget } from "../src/waits";
import { tickCases } from "./tick-cases";

const cases: Record<string, string> = {
  "an approved task that hands out the gated step: both runs are told the followup has no approval": `
    put("T-9701", { gate_override: "D-9701" }, "Publish foo 1.2.0. Approved in D-9701.");
    await run({ status: "delegated", summary: "no login here", followups: [{ title: "Publish foo", body: "Run cargo publish. Approved in D-9701.", agent: "lead" }] });
    assert.match(prompts[0], /holds the owner's approval D-9701/);
    assert.match(prompts[0], /everything else can go to followups as usual/);
    assert.match(prompts[0], /a followup does not get it, and is refused .*cargo publish/);
    assert.equal(refused[0], false);
    const child = readDoc(list(P("tasks", "inbox"))[0]);
    assert.equal(child.meta.parent, "T-9701");
    assert.equal(child.meta.gate_override, undefined);
    writeDoc(file("inbox", child.meta.id), { ...child.meta, planned: "yes", cli: "bun" }, child.body); // CI has no claude to default to
    await run({ status: "done", summary: "stopped" });
    assert.equal(prompts.length, 2, "the followup did not run");
    assert.match(prompts[1], /holds no owner approval, so these commands are refused before they run, on every machine: .*cargo publish/);
    assert.doesNotMatch(prompts[1], /holds the owner's approval/);
    assert.equal(refused[1], true);`,
  "an approved task moves to the machine with the login and keeps its approval there": `
    put("T-9702", { gate_override: "D-9702", requires: "host:worker" }, "Publish foo 1.2.0.");
    await run({ status: "waiting", summary: "tag pushed", waiting_on: "cargo publish", move_to: "macbook" });
    const { meta, body } = readDoc(file("inbox", "T-9702"));
    assert.deepEqual([meta.gate_override, meta.host, meta.requires || "", meta.moves, meta.claimed_by, meta.status], ["D-9702", "macbook", "", "1", undefined, undefined]);
    assert.match(body, /Moved here from worker with its approval. Still to do: cargo publish/);
    assert.ok(!existsSync(file("active", "T-9702")) && !existsSync(file("waiting", "T-9702")));
    await run({ status: "done", summary: "wrong machine" });
    assert.equal(prompts.length, 1, "the old machine took it again");
    here = "macbook";
    await run({ status: "done", summary: "published" });
    assert.deepEqual([prompts.length, refused[1]], [2, false]);
    assert.equal(readDoc(file("done", "T-9702")).meta.gate_override, undefined);`,
  "an answer changed on another host while the task moves takes the approval with it": `
    put("T-9704", { gate_override: "D-9704" }, "Publish foo 1.2.0.");
    onPush = (msg) => { // the push conflicts, and sync restores the claim the owner's correction was written to
      if (!msg.includes("waiting T-9704")) return true;
      const { meta, body } = readDoc(file("inbox", "T-9704"));
      writeDoc(file("active", "T-9704"), { ...meta, gate_override: undefined }, "Publish foo 1.2.0.\\n\\n## Owner correction to D-9704 (owner)\\ndo not publish\\n");
      return false;
    };
    await run({ status: "waiting", summary: "no login", waiting_on: "cargo publish", move_to: "macbook" });
    const { meta, body } = readDoc(file("inbox", "T-9704"));
    assert.deepEqual([meta.gate_override, meta.host], [undefined, "macbook"]);
    assert.match(body, /do not publish/);
    assert.ok(!existsSync(file("active", "T-9704")));`,
  "a changed answer reaches a parked task and closes its gate": `
    const { amendDecision } = await import("./src/decisions");
    for (const [id, extra] of [["T-9705", { wait_kind: "human" }], ["T-9706", { children: "T-1" }]]) {
      writeDoc(P("decisions", "closed", "D-" + id.slice(2) + ".md"), { id: "D-" + id.slice(2), task: id, answer: "A" }, "card");
      writeDoc(file("waiting", id), { id, title: "x", status: "waiting", gate_override: "D-" + id.slice(2), ...extra }, "Publish foo.");
      assert.equal(amendDecision("D-" + id.slice(2), "do not publish", "owner(chat)"), id);
    }
    const human = readDoc(file("inbox", "T-9705")), parent = readDoc(file("waiting", "T-9706"));
    assert.deepEqual([human.meta.gate_override, human.meta.wait_kind, parent.meta.gate_override, parent.meta.children], [undefined, undefined, undefined, "T-1"]);
    for (const t of [human, parent]) assert.match(t.body, /do not publish/);
    assert.ok(!existsSync(file("waiting", "T-9705")));`,
  "a move that cannot happen parks on the short timer and says why": `
    put("T-9703", { gate_override: "D-9703" }, "Publish foo 1.2.0.");
    await run({ status: "waiting", summary: "no login", waiting_on: "the owner", wait_kind: "human", wait_check: "false", move_to: "nowhere" });
    const { meta, body } = readDoc(file("waiting", "T-9703"));
    assert.equal(meta.gate_override, "D-9703");
    assert.equal(meta.wait_check, undefined); // a check would push the wake to two hours
    assert.ok(Date.parse(meta.wake_at) < Date.now() + 20 * 60_000);
    assert.match(body, /Not moved:.*no machine named "nowhere"/);`,
};

tickCases(cases);

test("only an approved task moves, only to a machine that can run it, and not forever", () => {
  const workers = [{ host: "mac", caps: ["host:mac", "os:macos"], paused: { ios: "no simulator" }, seen: new Date().toISOString(), busy: 0, version: "1" }];
  const go = (meta: Record<string, string>, move_to: unknown = "mac", status = "waiting") => moveTarget(meta, { status, move_to }, "linux", workers);
  const ok = { gate_override: "D-1" };
  expect(go(ok)).toEqual({ host: "mac", requires: "" });
  expect(go({ ...ok, requires: "host:linux,os:macos,ios" }, "host:mac")).toEqual({ host: "mac", requires: "os:macos,ios" });
  expect(go({})).toBeUndefined();
  for (const bad of [null, 3, "", ["mac"]]) expect(go(ok, bad)).toBeUndefined();
  expect(go(ok, "mac", "done")).toBeUndefined();
  expect(go({ ...ok, requires: "os:linux" })).toHaveProperty("refused");
  expect(go(ok, "linux")).toEqual({ refused: "it already runs on linux" });
  expect(moveTarget(ok, { status: "waiting", move_to: "mac" }, "linux", workers, Date.now() + 25 * 3600_000)).toEqual({ refused: "mac has not been online for a day" });
  expect(go({ ...ok, moves: "3" })).toHaveProperty("refused");
});
