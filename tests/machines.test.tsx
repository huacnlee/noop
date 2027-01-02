import { describe, expect, open, test } from "nsh/test";
import type { HostInfo, Status } from "../src/state/hub";
import { agentsOn, branchLink, chipName, fanLink, fleetAccounts, fleetTotals, hardwareLine, machineKind, machinesOf, memoryGB, turnsOf, usageOf } from "../src/state/machines";
import { machineArt } from "../src/ui/machine-art";

const host = (name: string, extra: Partial<HostInfo> = {}): HostInfo => ({ host: name, caps: ["os:linux", "arch:x64"], ...extra });
const status = (hosts: HostInfo[], away: Status["away"] = [], done = 0): Status => ({ tasks: { proposed: 0, inbox: 0, active: 0, blocked: 0, failed: 0, done }, active: [], decisions: [], hosts, away });

describe("what a machine is", () => {
  test("its reported hardware decides the drawing, then its name, then its system", () => {
    const kind = (name: string, extra: Partial<HostInfo> = {}) => machineKind(host(name, extra));
    expect(kind("a", { hw: { model: "Mac mini" } })).toBe("mini");
    expect(kind("a", { hw: { model: "Mac Studio" } })).toBe("studio");
    expect(kind("a", { hw: { model: "MacBook Air" } })).toBe("laptop");
    expect(kind("a", { hw: { model: "iMac" } })).toBe("imac");
    expect(kind("my-macbook", { hw: { model: "Mac Pro" } })).toBe("tower");
    expect(kind("a", { hw: { chassis: 10 } })).toBe("laptop");
    expect(kind("a", { hw: { model: "PowerEdge R650", chassis: 23 } })).toBe("server");
    expect(kind("mini", { hw: { model: "MS-7D75", chassis: 3 } })).toBe("tower");
    // a machine whose version does not report hardware yet
    expect(kind("jason-macmini-lb", { os: "macos" })).toBe("mini");
    expect(kind("huacnlee-macbook", { os: "macos" })).toBe("laptop");
    expect(kind("office", { os: "macos" })).toBe("mini");
    expect(kind("cloud-1")).toBe("server");
    expect(kind("omarchy")).toBe("tower");
  });

  test("processors and memory read as people say them", () => {
    expect(chipName("Apple M4 Pro")).toBe("M4 Pro");
    expect(chipName("AMD Ryzen 9 7900X 12-Core Processor")).toBe("Ryzen 9 7900X");
    expect(chipName("13th Gen Intel(R) Core(TM) i7-13700K")).toBe("Core i7-13700K");
    expect(chipName("Intel(R) Xeon(R) CPU E5-2680 v4 @ 2.40GHz")).toBe("Xeon E5-2680 v4");
    expect(chipName("AMD Ryzen 7 PRO 7840U w/ Radeon 780M Graphics")).toBe("Ryzen 7 PRO 7840U");
    expect([26, 33, 34, 69, 137].map((memTotalGB) => memoryGB({ stats: { memTotalGB } }))).toEqual([24, 32, 32, 64, 128]);
    expect(memoryGB({ stats: {} })).toBe(null);
    expect(hardwareLine(host("a", { hw: { chip: "Apple M4" }, stats: { memTotalGB: 17 } }))).toBe("M4 · 16 GB");
    expect(hardwareLine(host("a", { arch: "x64" }))).toBe("Linux x64");
  });

  test("usage is what is in use, and a figure the machine does not send stays unknown", () => {
    expect(usageOf(host("a", { stats: { cpuBusyPct: 57.4, loadRatio: 3, memFreePct: 50, diskFreePct: 38 } }))).toEqual({ cpu: 57, mem: 50, disk: 62 });
    expect(usageOf(host("a", { stats: { loadRatio: 3 } }))).toEqual({ cpu: 100, mem: null, disk: null });
    expect(usageOf(host("a"))).toEqual({ cpu: null, mem: null, disk: null });
  });

  test("every machine has its own line drawing, with lines as thick at any size", () => {
    const kinds = ["laptop", "mini", "studio", "imac", "tower", "server"] as const;
    const row = kinds.map((k) => decodeURIComponent(machineArt(k, 36)));
    for (const svg of row) expect(svg.startsWith("data:image/svg+xml,<svg") && svg.endsWith("</svg>") && !/undefined|NaN/.test(svg)).toBe(true);
    expect(new Set(row).size).toBe(kinds.length);
    expect(row[0].includes('stroke-width="1.25"')).toBe(true);
    expect(decodeURIComponent(machineArt("laptop", 72)).includes('stroke-width="0.63"')).toBe(true); // drawn twice as large
  });
});

describe("the fleet", () => {
  test("machines keep their places: the primary, the others by name, the offline ones last", () => {
    const s = status([host("b10"), host("b2"), host("z", { primary: true })], [host("a"), host("b2")]);
    expect(machinesOf(s).map((m) => [m.host, !!m.away])).toEqual([["z", false], ["b2", false], ["b10", false], ["a", true]]);
    expect(machinesOf(null)).toEqual([]);
    expect(machinesOf({ ...status([host("a")]), away: undefined }).length).toBe(1); // an older hub
  });

  test("totals count what is online and the tasks listed now, not a heartbeat's count from before they ended", () => {
    const run = (id: string) => ({ id, title: id, agent: "lead" });
    const s = status([host("a", { busy: 1, running: [run("T-1"), run("T-2")], stats: { cores: 12 } }), host("b", { busy: 3, stats: { cores: 24 } }), host("d", { busy: 1, running: [] })], [host("c", { stats: { cores: 99 } })], 1234);
    expect(fleetTotals(s)).toEqual({ online: 3, known: 4, cores: 36, working: 5, busy: 2, done: 1234 });
  });

  test("an account shared by machines is one row with its state on each", () => {
    const acc = (state: "ok" | "cooldown") => [{ cli: "claude", name: "default", label: "Max", state }];
    const rows = fleetAccounts([host("a", { accounts: acc("ok") }), host("b", { accounts: acc("cooldown") }), host("c")]);
    expect(rows.map((r) => [r.key, r.label, r.on.map((x) => `${x.host}:${x.state}`)])).toEqual([["claude/default", "Max", ["a:ok", "b:cooldown"]]]);
  });
});

describe("the map", () => {
  test("an agent with several tasks on a machine shows once", () => {
    const run = (id: string, agent: string) => ({ id, title: id, agent });
    expect(agentsOn(host("a", { running: [run("T-1", "lead"), run("T-2", "dev"), run("T-3", "lead")] }))).toEqual(["lead", "dev"]);
    expect(agentsOn(host("a", { busy: 2 }))).toEqual([]); // an older hub sends a count and no list
  });

  test("a line starts at the hub, ends at its machine and knows its length", () => {
    const level = fanLink({ x: 10, y: 50 }, { x: 110, y: 50 });
    expect(level.d).toBe("M10 50C62 50 58 50 110 50");
    expect(Math.abs(level.length - 100)).toBeLessThan(0.5);
    const up = fanLink({ x: 0, y: 200 }, { x: 120, y: 0 });
    expect(up.length).toBeGreaterThan(Math.hypot(120, 200));
    expect(up.length).toBeLessThan(320);
    const branch = branchLink({ x: 20, y: 0 }, { x: 60, y: 100 });
    expect(branch.d.startsWith("M20 0V86C")).toBe(true);
    expect(branch.d.endsWith("H60")).toBe(true);
    expect(branch.length).toBeGreaterThan(Math.hypot(40, 100));
    expect(branch.length).toBeLessThan(140);
  });

  test("the lights set out one after another and the last arrives before the clock turns", () => {
    for (let n = 1; n <= 20; n++) {
      const { duration, turns } = turnsOf(n);
      expect(turns.length).toBe(n);
      expect(turns[0].from).toBeGreaterThan(0.001);
      for (const [i, t] of turns.entries()) {
        expect(t.to).toBeGreaterThan(t.from);
        if (i) expect(t.from).toBeGreaterThan(turns[i - 1].from);
      }
      // the tail (0.3 of a way) and the ring (0.75) still fit in the turn
      const last = turns[n - 1];
      expect(last.to + (last.to - last.from) * 0.75).toBeLessThan(1);
      expect(duration).toBeLessThan(13000);
    }
    expect(turnsOf(0).turns).toEqual([]);
  });
});

describe("the Machines page", () => {
  const demo = { storage: { "hub.url": "http://demo", "hub.token": "demo", "hub.notifyAsked": "1", "hub.lang": "en" }, network: {} };

  test("one sidebar entry opens the map; it names machines and agents, and the private things stay under it", async () => {
    const app = await open("../App.tsx", { ...demo, width: 1280, height: 860, platform: "macos" });
    await app.waitFor("id:sidebar-machines");
    expect(app.shows("id:sidebar-scroll >> text:studio")).toBe(false);
    await app.press("id:sidebar-machines");
    await app.waitFor("id:machine-studio");
    for (const id of ["linux-box", "mac-mini", "macbook", "rack-01"]) expect(app.shows(`id:machine-${id}`)).toBe(true);
    expect(app.shows("5 agents at work on 4 machines")).toBe(true);
    expect(app.shows("4/5 online · 72 CPU cores · 43 tasks done")).toBe(true);
    for (const secret of ["Weekly dependency audit", "Draft the launch blog post", "Review the open pull requests", "/192\\.168/", "/claude|codex/i"]) expect([secret, app.shows(`id:fleet-map >> text:${secret}`)]).toEqual([secret, false]);
    expect(app.shows("id:fleet-tasks >> text:Weekly dependency audit")).toBe(true);
    await app.press("id:working-T-0118");
    await app.waitFor("Task T-0118");
  });

  test("pointing at a machine makes its own tasks stand out, and leaving it puts the list back", async () => {
    const app = await open("../App.tsx", { ...demo, width: 1280, height: 860, platform: "macos" });
    await app.press("id:sidebar-machines");
    await app.waitFor("id:machine-linux-box");
    const shown = (id: string) => Math.round(Number(app.viewStyle(`id:working-${id}`)?.opacity ?? 1) * 100);
    await app.hover("id:machine-linux-box");
    expect([shown("T-0118"), shown("T-0112")]).toEqual([100, 35]); // on linux-box, on mac-mini
    await app.hover("id:sidebar-machines");
    expect([shown("T-0118"), shown("T-0112")]).toEqual([100, 100]);
  });

  test("while the primary is offline the map says so and nothing moves on it", async () => {
    const URL = "https://noop.example.io", beat = { ...host("box", { running: [{ id: "T-1", title: "x", agent: "lead" }] }) };
    const at = (hub: Status["hub"]) => open("../App.tsx", { storage: { ...demo.storage, "hub.url": URL }, network: { [`GET ${URL}/api/status`]: { body: { ...status([beat]), hub } }, [`GET ${URL}/api/feed*`]: { body: { events: [] } } }, width: 1280, height: 860, platform: "macos" });
    const app = await at({ online: false });
    await app.press("id:sidebar-machines");
    await app.waitFor("id:fleet-map >> text:Primary offline"); // one machine alone still leaves room for the hub's name and state
    const up = await at({ online: true });
    await up.press("id:sidebar-machines");
    await up.waitFor("id:machine-box");
    expect(up.shows("Primary offline")).toBe(false);
  });

  test("a machine opens its page, an offline one does not, and back returns to the map", async () => {
    const app = await open("../App.tsx", { ...demo, width: 1280, height: 860, platform: "macos" });
    await app.press("id:sidebar-machines");
    await app.waitFor("id:machine-mac-mini");
    expect(app.shows("Seen 7 h ago")).toBe(true);
    await app.press("id:machine-mac-mini");
    await app.waitFor("Mac mini · M4 Pro · 48 GB");
    await app.press("label:Back to Machines");
    await app.waitFor("id:fleet-map");
  });
});
