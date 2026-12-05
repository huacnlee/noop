import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { P, writeDoc } from "../src/core";
import { deliverDailyReports, queueDailyReport } from "../src/daily-report";
import { notify } from "../src/notify";
import { feed, MEDIA } from "../src/server";
import { basename, join } from "node:path";

test("daily report keeps the five lines and attachment together and attempts each separate channel once", async () => {
  const id = "T-99201", summary = "one\ntwo\nthree\nfour\nfive";
  const calls: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    calls.push(path);
    if (path === "/api/push/daily-report") {
      expect(await req.json()).toEqual({ ref: id, text: summary });
      return Response.json({ sent: 1, removed: 0, total: 1 });
    }
    return new Response(null, { status: path === "/ntfy" ? 201 : 503 });
  } });
  try {
    const url = server.url.origin;
    const cfg = { host: { name: "primary" }, fleet: { primary: "primary" }, cloud: { url }, server: { token: "test" },
      notify: { ntfy_url: url + "/ntfy", slack_webhook: url + "/slack" } };
    mkdirSync(P("journal"), { recursive: true });
    queueDailyReport(id, summary);
    await deliverDailyReports(cfg);
    expect(calls).toEqual([]);
    writeDoc(P("tasks", "done", id + ".md"), { id, source: "routine:daily-report" }, summary);
    const report = P("report.md");
    writeFileSync(report, "report contents");
    await notify("daily report\n" + summary, cfg, { kind: "system", ref: id, attachments: [report], quiet: true });
    const chat = feed().filter(e => e.ref === id);
    expect(chat).toHaveLength(1);
    expect(chat[0].text.split("\n").slice(1).join("\n")).toBe(summary);
    expect(readFileSync(join(MEDIA, basename(chat[0].attachments![0])), "utf8")).toBe("report contents");
    queueDailyReport(id, "replay");
    await Promise.all([deliverDailyReports(cfg), deliverDailyReports(cfg)]);
    queueDailyReport(id, summary);
    await deliverDailyReports(cfg);
    expect(calls.sort()).toEqual(["/api/push/daily-report", "/ntfy", "/slack"]);
    const receipt = JSON.parse(readFileSync(P("notifications", "daily-report", id + ".json"), "utf8"));
    expect(receipt.external).toEqual(["ntfy:HTTP-201"]);
    expect(receipt.unconfirmed).toEqual(["slack"]);
    expect(receipt.webPush).toEqual({ sent: 1, removed: 0, total: 1 });
    expect(existsSync(P("notifications", "pending", id + ".json"))).toBe(false);
  } finally { server.stop(true); }
});
