import { expect, open, test } from "nsh/test";

const url = "http://hub.test:8787";
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const done = { id: "T-0005", title: "Fix the login page", agent: "lead", state: "done", created: at(90), updated: at(10), prs: ["acme/web#12"] };
const empty = { tasks: {}, active: [], decisions: [], recent: [done], hosts: [], stars: [] as unknown[] };
const pr = {
  id: "acme/web#7", repo: "acme/web", number: 7, url: "https://github.com/acme/web/pull/7", title: "Fix login", body: "", excerpt: "", author: "me", isDraft: false,
  createdAt: at(80), updatedAt: at(20), baseRef: "main", headRef: "agent/T-0005-login", headSha: "aaaa", additions: 1, deletions: 1, changedFiles: 1, mergeable: "MERGEABLE",
  allowedMethods: ["squash"], reviewStatus: "approved", reviewSource: "github", reviewStale: false, staleRcDays: 0, risks: { apiChange: false, perfRegression: false },
  unresolvedThreads: 0, ci: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] }, involvesMe: true, detailFetchedAt: at(1),
  linkedTasks: [{ id: "T-0005", title: done.title, state: "done", agent: "lead" }],
};
const start = (o: { status?: unknown; star?: (r: { body?: string | null }) => unknown }) => open("../App.tsx", {
  storage: { "hub.url": url, "hub.token": "tok" }, locale: "en-US", width: 1200, height: 860, platform: "macos",
  network: {
    [`GET ${url}/api/feed`]: { body: { events: [{ id: "e1", ts: at(5), from: "lead", kind: "notice", text: "See T-0005" }] } },
    [`GET ${url}/api/feed?*`]: { body: { events: [] } },
    [`GET ${url}/api/status`]: { body: o.status ?? empty },
    [`GET ${url}/api/prs`]: { body: { items: [pr], repos: ["acme/web"], updatedAt: at(1), ops: [] } },
    [`GET ${url}/api/tasks/get?*`]: { body: { ...done, request: "Please fix the login page", runs: [{ ts: at(12), host: "mac", cli: "claude", status: "done", summary: "The login page works again." }], decisions: [], events: [
      { id: "x1", ts: at(40), from: "lead@mac", kind: "notice", ref: "T-0005", thread: true, text: "Found the cause.", attachments: ["/media/1731000000000-report.md"] },
    ] } },
    [`POST ${url}/api/tasks/star`]: (o.star ?? (() => ({ body: { ok: true } }))) as never,
  },
});

test("a task starred on its page is listed in the sidebar at once, and leaves it when the star is taken back", async () => {
  const sent: unknown[] = [];
  const app = await start({ star: (r) => { sent.push(JSON.parse(r.body!)); return { body: { ok: true } }; } });
  await app.press("id:side-recent");
  await app.press("text:Fix the login page");
  await app.waitFor("id:star-task");
  await app.press("id:star-task");
  await app.waitFor("id:star-T-0005");
  expect(sent).toEqual([{ id: "T-0005", on: true }]);
  await app.press("id:star-task");
  await app.waitFor("id:star-T-0005", { state: "gone" });
  expect(sent.length).toBe(2);
});

test("a star the hub did not take is taken back", async () => {
  const app = await start({ star: () => ({ status: 500, body: { error: "no" } }) });
  const said: string[] = [];
  app.onDialog((d) => { said.push(d.title ?? ""); return "OK"; });
  await app.press("id:side-recent");
  await app.press("text:Fix the login page");
  await app.waitFor("id:star-task");
  await app.press("id:star-task");
  await app.waitUntil(() => said.length > 0);
  await app.waitFor("id:star-T-0005", { state: "gone" });
});

test("an older hub, which keeps no stars, offers none", async () => {
  const { stars: _, ...old } = empty;
  const app = await start({ status: old });
  await app.press("id:side-recent");
  await app.press("text:Fix the login page");
  await app.waitFor("id:task-title");
  expect(app.shows("id:star-task")).toBe(false);
});

test("a task's page lists its pull requests: the open one that names it, and the merged one it reported", async () => {
  const app = await start({});
  await app.press("id:side-recent");
  await app.press("text:Fix the login page");
  await app.waitFor("id:task-prs");
  await app.waitFor("id:msg-pr-open-web#7");
  await app.waitFor("id:task-pr-acme/web#12");
});

test("a pull request shows the whole conversation of its task: the request, what was said, its files and the result", async () => {
  const app = await start({});
  await app.press("id:sidebar-prs");
  await app.press("text:Fix login");
  await app.press("id:pr-tab-chat");
  await app.waitFor("id:pr-chat-task-title");
  await app.waitFor("text:Please fix the login page");
  await app.waitFor("text:Found the cause.");
  await app.waitFor("id:pr-chat-doc-report.md");
  await app.waitFor("text:The login page works again.");
});
