// The Worker answers a settings save at once and queues it for the primary, which works through its inbox in order: a
// chat message ahead of it can take minutes. Until then the primary's own snapshots still hold the old settings.
import { Database } from "bun:sqlite";
import { expect, mock, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { startCloudBridge } from "../src/cloud";
import { P } from "../src/core";

mock.module("cloudflare:workers", () => ({ DurableObject: class {} }));
mock.module("cloudflare:email", () => ({ EmailMessage: class {} }));
mock.module("cloudflare:sockets", () => ({ connect: () => { throw new Error("No network in this test"); } }));
const workerModule = "../cloud/src/index";
const { Hub } = await import(workerModule);

/** The Worker's request handler over an in-memory database, without Cloudflare's runtime. */
function worker() {
  const db = new Database(":memory:");
  db.run("CREATE TABLE inbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT)");
  const kv = new Map<string, string>();
  const noop = () => {};
  const self = Object.assign(Object.create(Hub.prototype), {
    sql: { exec: (q: string, ...args: any[]) => { const rows = db.query(q).all(...args); return { toArray: () => rows }; } },
    ctx: { getWebSockets: () => [] }, flushed: new Map(), machineIps: new Map(), inboxWaiters: new Set(), acked: 0,
    get: (k: string) => (kv.has(k) ? JSON.parse(kv.get(k)!) : null), set: (k: string, v: unknown) => void kv.set(k, JSON.stringify(v)),
    credential: () => "", who: async (req: Request) => (req.headers.get("x-as") === "machine" ? "machine" : { email: "me" }),
    touchHost: noop, pushStatus: noop, pushPrs: noop, level: () => "ok", mcp: { onChanged: noop },
  });
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const r: Response = await Hub.prototype.handle.call(self, new Request(`https://hub.test${path}`, { method, headers: { "x-as": as }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return r.json() as Promise<any>;
  };
  return call;
}
const tags = (v: any) => v.current.fleet?.host_tags;

test("a snapshot from before a save does not undo it", async () => {
  const call = worker();
  const old = { current: { fleet: { host_tags: { macbook: ["gpu", "ios"] } } }, effective: { github: { repos: ["a/b"] } } };
  await call("machine", "PUT", "/api/host/state", { settings: old, inbox: 0 });
  await call("owner", "PUT", "/api/settings", { fleet: { host_tags: { macbook: ["appstore"] } } });
  await call("owner", "PUT", "/api/settings", { github: { repos: ["a/b", "c/d"] } });
  await call("machine", "PUT", "/api/host/state", { settings: old, inbox: 0 }); // the primary has not read its inbox yet
  const v = await call("owner", "GET", "/api/settings");
  expect(tags(v)).toEqual({ macbook: ["appstore"] });
  expect(v.effective.github.repos).toEqual(["a/b", "c/d"]);
  // the next save answers with both, so the client does not fall back either
  expect(tags(await call("owner", "PUT", "/api/settings", { fleet: { host_tags: { mini: ["bench"] } } }))).toEqual({ macbook: ["appstore"], mini: ["bench"] });
});

test("once the primary has applied a save, its own snapshot wins", async () => {
  const call = worker();
  await call("owner", "PUT", "/api/settings", { fleet: { host_tags: { mini: ["os:linux", "gpu"] } } });
  const { items } = await call("machine", "GET", "/api/host/inbox?after=0");
  // applied (without the tag it refuses) but not acknowledged yet
  await call("machine", "PUT", "/api/host/state", { settings: { current: { fleet: { host_tags: { mini: ["gpu"] } } } }, inbox: items[0].seq });
  expect(tags(await call("owner", "GET", "/api/settings"))).toEqual({ mini: ["gpu"] });
  await call("machine", "GET", `/api/host/inbox?after=${items[0].seq}`);
  await call("machine", "PUT", "/api/host/state", { settings: { current: {} }, inbox: items[0].seq });
  expect(tags(await call("owner", "GET", "/api/settings"))).toBeUndefined();
});

test("the primary says which saves its snapshot already has", async () => {
  mkdirSync(P("agents"), { recursive: true });
  const pushed: any[] = [];
  let read = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === "/api/host/state") { pushed.push(await req.json()); return Response.json({ ok: true, watchers: 0 }); }
      if (u.pathname === "/api/host/inbox") {
        const after = Number(u.searchParams.get("after"));
        return Response.json({ items: read++ || after >= 7 ? [] : [{ seq: 7, type: "settings", patch: { fleet: { host_tags: { mini: ["gpu"] } } } }] });
      }
      return Response.json({ ok: true });
    },
  });
  startCloudBridge({ cloud: { url: `http://127.0.0.1:${server.port}`, poll_seconds: 600 }, server: { token: "t" } } as any);
  const has = (s: any) => s.settings.current.fleet?.host_tags?.mini?.[0] === "gpu";
  for (const end = Date.now() + 60_000; !pushed.some((s) => s.inbox === 7) && Date.now() < end; ) await Bun.sleep(10);
  server.stop(true);
  rmSync(P("settings.json"), { force: true });
  expect(pushed.filter((s) => s.inbox === 7).length).toBeGreaterThan(0);
  expect(pushed.filter((s) => s.inbox === 7).every(has)).toBe(true);
}, 90_000);
