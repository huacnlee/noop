import { describe, expect, open, test } from "nsh/test";
import { createDemoHub, isDemo } from "../src/state/demo";

describe("demo server", () => {
  test("demo addresses are recognised, real ones are not", () => {
    expect(isDemo("http://demo")).toBe(true);
    expect(isDemo("demo")).toBe(true);
    expect(isDemo("https://demo.example.com")).toBe(false);
    expect(isDemo("https://noop.acme.workers.dev")).toBe(false);
  });

  test("signs in with any code and a message becomes a finished task", async () => {
    const hub = createDemoHub({ pace: 0 });
    expect((await hub.handle("POST", "/api/auth/start", { email: "x@y.z" })).data).toEqual({ ok: true, delivery: "demo" });
    expect((await hub.handle("POST", "/api/auth/verify", { code: "ANYTHING", totp: "123456" })).status).toBe(200);
    const frames: string[] = [];
    hub.connect((f) => frames.push(f));
    const before = hub.status().tasks.done;
    await hub.handle("POST", "/api/messages", { text: "Check the website for broken links" });
    expect(hub.status().tasks.done).toBe(before + 1);
    const feed = (await hub.handle("GET", "/api/feed")).data as { events: { from: string; text: string }[] };
    expect(feed.events.some((e) => e.from === "lead@studio" && e.text.includes("214 links"))).toBe(true);
    expect(frames.some((f) => f.includes("$status"))).toBe(true);
  });

  test("a question is discussed where it is asked, and only an agreed step starts work", async () => {
    const hub = createDemoHub({ pace: 0 });
    const thread = async (id: string) => ((await hub.handle("GET", `/api/tasks/get?id=${id}`)).data as { state: string; events: { from: string; text: string; proposal?: string; thread?: boolean }[] });
    const sent = (await hub.handle("POST", "/api/prs/action", { repo: "longbridge/nsh", number: 8559, action: "custom", note: "Is this safe to merge?" })).data as { taskId: string };
    const talk = await thread(sent.taskId);
    expect(talk.state).toBe("discussion");
    expect(talk.events.map((e) => e.from)).toEqual(["owner", "hub"]);
    await hub.handle("POST", "/api/messages", { text: talk.events[1].proposal, reply_to: sent.taskId, thread: true, act: true });
    expect((await thread(sent.taskId)).state).toBe("done");

    // in the main chat: one answer, kept with the general discussion, and no new work
    const before = hub.status().tasks.done;
    for (const text of ["Is the cache worth it?", "And for search?"]) await hub.handle("POST", "/api/messages", { text });
    expect(hub.status().tasks.done).toBe(before);
    expect((await thread("T-0100")).events.filter((e) => e.proposal).length).toBe(2);
  });

  test("answering the open decision closes it", async () => {
    const hub = createDemoHub({ pace: 0 });
    expect(hub.status().decisions.map((d) => d.id)).toEqual(["D-0041", "P-0007"]);
    await hub.handle("POST", "/api/messages", { text: "D-0041 A", reply_to: "D-0041" });
    expect(hub.status().decisions.map((d) => d.id)).toEqual(["P-0007"]);
  });

  test("history, task detail, channels, files and settings answer", async () => {
    const hub = createDemoHub({ pace: 0 });
    const list = (await hub.handle("GET", "/api/tasks?limit=30&offset=0&q=login")).data as { tasks: { id: string }[]; total: number };
    expect(list.tasks.map((t) => t.id)).toEqual(["T-0116"]);
    const task = (await hub.handle("GET", "/api/tasks/get?id=T-0116")).data as { decisions: string[]; events: unknown[] };
    expect(task.decisions).toEqual(["D-0041"]);
    expect(task.events.length).toBeGreaterThan(0);
    const ch = (await hub.handle("GET", "/api/channels")).data as { channels: { slug: string }[] };
    expect(ch.channels.map((c) => c.slug)).toEqual(["website"]);
    expect((await hub.handle("GET", "/api/files/read?path=memory%2Fpreferences.md")).status).toBe(200);
    expect((await hub.handle("GET", "/media/demo-report.md")).text).toContain("PR #42");
    expect((await hub.handle("PUT", "/api/settings", { max_parallel: 2 })).status).toBe(200);
  });
});

describe("demo in the app", () => {
  test("the test account opens a working chat at once, without codes or any network", async () => {
    const app = await open("../App.tsx", { network: {} });
    await app.waitFor("Sign in to Noop");
    await app.type("id:email", "Demo@noop.dev");
    await app.press("id:send-code");
    await app.waitFor("id:composer");
    await app.waitFor("text:/Merge PR #42/");
    expect(app.storage()["hub.url"]).toBe("http://demo");
    expect(app.storage()["hub.email"]).toBe("demo@noop.dev");
  });

  for (const [platform, dark, light] of [["macos", "#ffffff0d", "#00000008"], ["linux", "#14181fff", "#f4f6f8ff"]] as const) {
    test(`${platform}: a decision card ${platform === "macos" ? "is a wash over the see-through pane" : "keeps the theme's card color"}`, async () => {
      const app = await open("../App.tsx", { platform, width: 1200, height: 800, network: {}, storage: { "hub.url": "http://demo", "hub.token": "demo", "hub.email": "demo@noop.dev" } });
      await app.waitFor("id:ask-card-D-0041");
      for (const [scheme, card] of [["dark", dark], ["light", light]] as const) {
        await app.setColorScheme(scheme);
        await app.waitUntil(() => app.viewStyle("id:ask-card-D-0041")?.backgroundColor === card);
      }
    });
  }

  test("the visible Try the demo link opens the demo on every platform", async () => {
    const app = await open("../App.tsx", { network: {} });
    await app.waitFor("id:try-demo");
    await app.press("id:try-demo");
    await app.waitFor("id:composer");
    expect(app.storage()["hub.url"]).toBe("http://demo");
  });

  test("the address demo signs in with the codes it shows", async () => {
    const app = await open("../App.tsx", { network: {} });
    await app.waitFor("Sign in to Noop");
    await app.clear("id:url");
    await app.type("id:url", "demo");
    await app.type("id:email", "review@example.com");
    await app.press("id:send-code");
    await app.waitFor("text:/Demo server: enter DEMO2026/");
    await app.type("id:totp", "000000");
    await app.type("id:code", "DEMO2026");
    await app.waitFor("id:composer");
  });

  test("an iPad upright shows the PR list or one PR, and both side by side once turned", async () => {
    const storage = { "hub.url": "http://demo", "hub.token": "demo", "hub.email": "demo@noop.dev", "hub.notifyAsked": "1" };
    const app = await open("../App.tsx", { network: {}, storage, width: 744, height: 1133, platform: "ios" });
    await app.waitFor("id:composer");
    await app.press("id:sidebar-prs");
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    expect(app.shows("id:pr-detail-scroll")).toBe(false);
    await app.press("id:pr-row-longbridge-nsh-8625");
    await app.waitFor("id:pr-detail-scroll");
    expect(app.shows("id:pr-row-longbridge-nsh-8625")).toBe(false);
    await app.type("id:pr-composer-input", "Check the side panel too");
    await app.setViewport(1133, 744);
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    expect(app.shows("id:pr-detail-scroll")).toBe(true);
    expect(app.shows("Check the side panel too")).toBe(true);
    // turned back, the PR is a page over the list again, with what was typed
    await app.setViewport(744, 1133);
    await app.waitUntil(() => !app.shows("id:pr-row-longbridge-nsh-8625"));
    expect(app.shows("Check the side panel too")).toBe(true);
    // what changes in the draft while upright is what shows beside the list
    await app.type("id:pr-composer-input", "Check the top panel");
    await app.setViewport(1133, 744);
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    expect(app.shows("text:/top panel/")).toBe(true);
    await app.setViewport(744, 1133);
    await app.waitUntil(() => !app.shows("id:pr-row-longbridge-nsh-8625"));
    await app.back();
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    expect(app.shows("id:pr-detail-scroll")).toBe(false);

    // a PR merged beside the list is not opened by turning upright
    await app.setViewport(1133, 744);
    await app.waitFor("id:pr-merge-btn");
    await app.press("id:pr-merge-btn");
    await app.waitFor("id:pr-merge-confirm-btn");
    await app.press("id:pr-merge-confirm-btn");
    await app.waitUntil(() => !app.shows("id:pr-row-longbridge-nsh-8625"));
    await app.setViewport(744, 1133);
    await app.waitFor("id:prs-list-column");
    await app.wait(300);
    expect(app.shows("id:prs-list-column")).toBe(true);
  });

  test("in a narrow desktop window the PR shortcuts leave a task opened from a PR alone", async () => {
    const storage = { "hub.url": "http://demo", "hub.token": "demo", "hub.email": "demo@noop.dev", "hub.notifyAsked": "1" };
    const app = await open("../App.tsx", { network: {}, storage, width: 860, height: 800, platform: "macos" });
    await app.waitFor("id:composer");
    await app.press("id:sidebar-prs");
    await app.waitFor("id:prs-filter-changes");
    await app.press("id:prs-filter-changes");
    await app.waitFor("id:pr-row-longbridge-nsh-8559");
    await app.keyboard.press("alt+j");
    await app.waitFor("id:page-pr");
    await app.press("label:Back to Pull Requests");
    await app.waitFor("id:prs-filter-ready");
    await app.press("id:prs-filter-ready");
    await app.waitFor("id:pr-row-longbridge-nsh-8625");
    await app.press("id:pr-row-longbridge-nsh-8625");
    await app.waitFor("id:pr-tab-details");
    await app.press("id:pr-tab-details");
    await app.waitFor("id:pr-linked-task-T-0116");
    await app.press("id:pr-linked-task-T-0116");
    await app.waitFor("id:page-task");
    await app.keyboard.press("alt+j");
    await app.wait(300);
    expect(app.shows("id:page-pr")).toBe(false);
    expect(app.shows("id:page-task")).toBe(true);
  });

  test("a press on the conversation ends typing, so the single-key shortcuts act on it", async () => {
    const storage = { "hub.url": "http://demo", "hub.token": "demo", "hub.email": "demo@noop.dev", "hub.notifyAsked": "1" };
    const app = await open("../App.tsx", { network: {}, storage, width: 1100, height: 800, platform: "linux" });
    await app.waitFor("text:/Merge PR #42/");
    await app.type("id:composer", "Hold on");
    await app.drag("id:timeline", { x: 1, y: 0 }, { hold: 0 }); // a click: nothing there is pressable
    await app.keyboard.press("shift+/");
    await app.waitFor("text:Focus the message box");
    expect(app.value("id:composer")).toBe("Hold on");
  });
});
