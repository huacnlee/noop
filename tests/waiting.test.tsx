import { describe, expect, open, test } from "nsh/test";
import { firstSeen, LINE_MS, LONG_MS, waitingLine } from "../src/state/waiting";

const at = "2027-01-02T08:00:00.000Z";

describe("waiting for an answer", () => {
  test("the line changes every few seconds and does not come back soon", () => {
    const seen = Array.from({ length: 10 }, (_, i) => waitingLine(at, i * LINE_MS)[1]);
    expect(new Set(seen).size).toBe(10);
    expect(waitingLine(at, LINE_MS - 1)).toEqual(waitingLine(at, 0));
  });

  test("a long wait says so, every other line", () => {
    const long = Math.ceil(LONG_MS / LINE_MS);
    expect(waitingLine(at, long * LINE_MS)[0]).toBe("This one deserves a longer think");
    expect(waitingLine(at, (long + 2) * LINE_MS)[0]).toBe("Still on it, not daydreaming");
    // five minutes, and clocks that disagree: always a line
    for (let ms = -60_000; ms < 300_000; ms += LINE_MS) expect(waitingLine(at, ms)[1].length).toBeGreaterThan(0);
    expect(waitingLine("", 0)[1].length).toBeGreaterThan(0);
  });

  test("a wait is timed by this device's clock, and goes on when its row is made again", () => {
    expect(firstSeen(at, 5000)).toBe(5000);
    expect(firstSeen(at, 9000)).toBe(5000);
    expect(firstSeen("2027-01-02T08:01:00.000Z", 9000)).toBe(9000);
  });

  test("the row moves to its next line by itself", async () => {
    const app = await open("./fixtures/waiting.tsx", { storage: { "hub.lang": "zh" }, width: 420, height: 120, platform: "macos" });
    await app.waitFor("id:waiting-line");
    const first = app.texts("id:waiting-line")[0];
    await app.waitUntil(() => app.texts("id:waiting-line")[0] !== first, { timeout: 8000 });
    expect(app.texts("id:waiting-line")[0].length).toBeGreaterThan(0);
  });
});
