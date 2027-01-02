import { expect, open, test } from "nsh/test";
import { reportText } from "../src/state/report-text";

const LONG = "标题栏按钮的修复已经推到分支上，复审通过，和主干没有冲突，现在只等自动检查跑完。上一轮网页检查失败，原因是主干上已经修好的旧问题（当时取不到日志。）；合入主干后重新推送。Windows 上跑了全部测试，只有热更新的七项失败，换回主干的代码也同样失败，已经另派任务处理。手机和真实窗口没有测。";

test("a dense paragraph is broken up between sentences, its words unchanged", () => {
  const out = reportText(LONG);
  const parts = out.split("\n\n");
  expect(parts.length).toBe(3);
  expect(parts[0]).toBe("标题栏按钮的修复已经推到分支上，复审通过，和主干没有冲突，现在只等自动检查跑完。");
  expect(parts.join("")).toBe(LONG); // no break inside the brackets, nothing lost
  expect(reportText("短句一。短句二。")).toBe("短句一。短句二。");
});

test("English breaks after a sentence, not after an abbreviation or inside a link", () => {
  const text = "The title bar fix is on the branch and the review passed without a finding. " +
    "It follows the platform, e.g. Windows keeps its own caption buttons and Linux vs. Windows differ in their order, see [the notes. All of them](https://x.test/a.b). " +
    "Every test passes on Linux and on Windows, and the seven that fail also fail on the main branch without it.";
  const parts = reportText(text).split("\n\n");
  expect(parts.length).toBe(3);
  expect(parts.join(" ")).toBe(text);
  const quoted = `*${text}*`;
  expect(reportText(quoted)).toBe(quoted); // no break inside emphasis
});

test("the line above a report is its task's title: bold, or left out where the page shows it", () => {
  const text = "Fix the title bar\nDone.\n等待: CI";
  expect(reportText(text, {})).toBe("**Fix the title bar**\n\nDone.\n\n**等待**：CI");
  expect(reportText(text, { title: "Fix the title bar" })).toBe("Done.\n\n**等待**：CI");
  expect(reportText(text)).toBe("Fix the title bar\nDone.\n\n**等待**：CI");
  expect(reportText("改好了。\n没测手机。", {})).toBe("改好了。\n没测手机。"); // a sentence is no title
  expect(reportText("改好了\n\n- 没测手机", {})).toBe("改好了\n\n- 没测手机");
});

test("lists, tables, quotes and code keep their shape", () => {
  for (const text of [`- ${LONG}\n- b`, `| a | ${LONG} |\n|---|---|\n| 1 | 2 |`, `> ${LONG}`, `\`\`\`\n${LONG}\n等待: x\n\`\`\``]) expect(reportText(text)).toBe(text);
});

const url = "http://hub.test:8787";
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const title = "标题栏按钮在 Windows 上错位";
const task = { id: "T-0005", title, agent: "rust-maintainer", state: "parked", created: at(90), updated: at(10), prs: ["acme/web#7"] };
const pr = {
  id: "acme/web#7", repo: "acme/web", number: 7, url: "https://github.com/acme/web/pull/7", title: "titlebar: Keep the caption buttons in place", body: "", excerpt: "", author: "me", isDraft: false,
  createdAt: at(80), updatedAt: at(20), baseRef: "main", headRef: "agent/T-0005-titlebar", headSha: "aaaa", additions: 12, deletions: 3, changedFiles: 2, mergeable: "MERGEABLE",
  allowedMethods: ["squash"], reviewStatus: "approved", reviewSource: "github", reviewStale: false, staleRcDays: 0, risks: { apiChange: false, perfRegression: false },
  unresolvedThreads: 0, ci: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] }, involvesMe: true, detailFetchedAt: at(1),
  linkedTasks: [{ id: "T-0005", title, state: "parked", agent: "rust-maintainer" }],
};
const from = "Pigsy@mac", ref = "T-0005";
const old = `${title}\nhttps://github.com/acme/web/pull/7 仍在等 CI。${LONG}\n等待: https://github.com/acme/web/pull/7 的 CI。运行显示 waiting 可能是自动延时，不是等人批准。`;
const laidOut = `${title}\n标题栏按钮已修好：https://github.com/acme/web/pull/7\n\n- 影响：窗口最大化后按钮不再偏移\n- 没测：手机和真实窗口\n- 只剩 \`app\` 一项检查在跑\n\n等待: https://github.com/acme/web/pull/7 的 CI 跑完`;

test("a pull request's conversation lays its reports out, without the title it shows above them", async () => {
  const app = await open("../App.tsx", {
    storage: { "hub.url": url, "hub.token": "tok", "hub.lang": "zh" }, locale: "zh-CN", width: 1200, height: 860, platform: "macos",
    network: {
      [`GET ${url}/api/feed`]: { body: { events: [{ id: "e1", ts: at(5), from, ref, kind: "notice", text: laidOut }] } },
      [`GET ${url}/api/feed?*`]: { body: { events: [] } },
      [`GET ${url}/api/status`]: { body: { tasks: {}, active: [], decisions: [], recent: [task], hosts: [], stars: [] } },
      [`GET ${url}/api/prs`]: { body: { items: [pr], repos: ["acme/web"], updatedAt: at(1), ops: [] } },
      [`GET ${url}/api/tasks/get?*`]: { body: { ...task, request: "修好标题栏按钮", runs: [], decisions: [], events: [{ id: "x1", ts: at(40), from, kind: "notice", ref, text: old }] } },
    },
  });
  const shot = async (name: string) => { if (process.env.NOOP_SHOT) { await app.wait(300); await app.screenshot(`${process.env.NOOP_SHOT}/${name}.png`); } };
  await app.waitFor("text:标题栏按钮已修好：web#7");
  await shot("main");
  await app.press("id:sidebar-prs");
  await app.waitFor(`text:${pr.title}`);
  await app.press(`text:${pr.title}`);
  await app.press("id:pr-tab-chat");
  await app.waitFor("id:pr-chat-task-title");
  await app.waitFor("text:没测：手机和真实窗口");
  await shot("pr");
});
