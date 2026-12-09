import { expect, open, test } from "nsh/test";

// The reader's content is its saved width, or 1 pt less once dragged: NSH 0.9 gives the divider its own point (nsh#4775).
const width = (app: Awaited<ReturnType<typeof open>>, n: number) =>
  app.waitUntil(() => app.shows(`text:Width: ${n}`) || app.shows(`text:Width: ${n - 1}`));

test("reader sheet resizes, maximizes to the chat width, restores and dismisses", async () => {
  const app = await open("./reader-sheet.fixture.tsx", { width: 1200, height: 800, platform: "macos" });
  await app.press("Open report");
  await width(app, 420);
  await app.drag("label:Resize report reader", { x: -100, y: 0 });
  await width(app, 520);
  await app.waitFor("text:Saved: 520");
  await app.press("Toggle maximize");
  await width(app, 960);
  await app.setViewport(1000, 700);
  await width(app, 760);
  await app.press("Toggle maximize");
  await width(app, 520);
  await app.keyboard.press("mod+alt+left");
  await width(app, 560);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:doc-side"));
  await app.press("Open report");
  await width(app, 560);
  await app.press("label:Close reader");
  await app.waitUntil(() => !app.shows("id:doc-side"));
});

test("picking another report keeps the open sheet in place", async () => {
  const app = await open("./reader-sheet.fixture.tsx", { width: 1200, height: 800, platform: "macos" });
  await app.press("Open report");
  await app.waitFor("text:Report: First");
  await app.press("Switch report");
  await app.waitFor("text:Report: Second");
  expect(app.shows("id:doc-side")).toBe(true);
  await app.press("label:Close reader");
  await app.waitUntil(() => !app.shows("id:doc-side"));
});
