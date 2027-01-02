/** Settings › Sponsor: on the desktop and the web, never where Apple's in-app purchase rule applies. */
import { expect, open, test } from "nsh/test";
import { canSponsor } from "../src/settings/sponsor";

const storage = { "hub.url": "http://demo", "hub.token": "demo", "hub.email": "demo@noop.dev" };

test("desktop and web builds have the page; phones and the Mac App Store do not", () => {
  for (const os of ["macos", "windows", "linux", "web"]) expect([os, canSponsor(os, "direct")]).toEqual([os, true]);
  for (const os of ["ios", "android"]) expect([os, canSponsor(os, "direct")]).toEqual([os, false]);
  expect(canSponsor("macos", "store")).toBe(false);
  expect(canSponsor("windows", "store")).toBe(true);
});

test("the card on the General page opens Sponsor, which the sidebar does not list", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1200, height: 800, network: {}, storage });
  await app.waitFor("id:user-menu"); // the sidebar is not up yet at times
  await app.press("id:user-menu");
  await app.press("id:settings");
  expect(app.shows("id:settings-tab-sponsor")).toBe(false);
  await app.press("id:sponsor-card");
  await app.waitFor("id:sponsor-github");
  await app.press("id:sponsor-github");
  await app.waitUntil(() => app.openedUrls().length > 0);
  expect(app.openedUrls()).toEqual(["https://github.com/sponsors/huacnlee"]);
  await app.press("text:@huacnlee");
  await app.waitUntil(() => app.openedUrls().length > 1);
  expect(app.openedUrls()[1]).toBe("https://x.com/huacnlee");
  app.dispose();
});

test("the account menu opens Sponsor", async () => {
  const app = await open("../App.tsx", { platform: "macos", width: 1200, height: 800, network: {}, storage });
  await app.waitFor("id:user-menu"); // the sidebar is not up yet at times
  await app.press("id:user-menu");
  await app.press("id:menu-sponsor");
  await app.waitFor("id:sponsor-github");
  app.dispose();
});
