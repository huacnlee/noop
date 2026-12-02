import { expect, test } from "nsh/test";
import { recentDocs } from "./files";

test("recentDocs lists the last 7 days of reports, newest first, once each", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  const docs = recentDocs([
    { ts: "2026-11-20T00:00:00Z", attachments: ["/m/old.md"] },
    { ts: "2026-11-28T00:00:00Z", attachments: ["/m/1731000000-a.md", "/m/x.png"] },
    { ts: "2026-11-30T00:00:00Z" },
    { ts: "2026-12-01T00:00:00Z", attachments: ["/m/b.md", "/m/1731000000-a.md"] },
  ], now);
  expect(docs.map((d) => d.name)).toEqual(["a.md", "b.md"]);
  expect(docs[0].ts).toBe("2026-12-01T00:00:00Z");
});
