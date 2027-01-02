import { describe, expect, open, test } from "nsh/test";

// The composer, the pills over a conversation and the Merge button are glass. A fill over the material, or a tint close to solid, turns them
// into flat slabs, which has happened twice. Do not raise these limits to make a change pass: see docs/DESIGN.md.
const MAX_TINT = 0.8;
// The send button alone is stronger: it has to stay black on the white composer.
const MAX_SEND_TINT = 0.9;
const MAX_BLUR_FILL = 0.8;
// The colored ones (new messages, Merge) are a light tint under a label of the color, never a block of it.
const MAX_COLOR_TINT = 0.3;

/** The alpha of `rgba(...)`, `#rrggbbaa`, the theme's `alpha()` (a `color-mix`) or `transparent`; any other color is solid. */
const alphaOf = (color?: string | null): number => {
  if (color == null || color === "transparent") return 0;
  const rgba = /^rgba\(.*,\s*([\d.]+)\)$/.exec(color);
  if (rgba) return Number(rgba[1]);
  const mix = /^color-mix\(in srgb, \S+ ([\d.]+)%, transparent\)$/.exec(color);
  if (mix) return Number(mix[1]) / 100;
  return /^#[0-9a-f]{8}$/i.test(color) ? Number.parseInt(color.slice(7), 16) / 255 : 1;
};

type Styles = Record<string, { backgroundColor?: string; backdropFilter?: string; boxShadow?: string; glassEffect?: string; glassTintColor?: string }>;

for (const colorScheme of ["dark", "light"] as const) describe(`the composer, pills and Merge are glass (${colorScheme})`, () => {
  test("Liquid Glass shows through a tint, with no fill over it", async () => {
    const app = await open("./fixtures/glass.tsx", { platform: "ios", colorScheme });
    const styles: Styles = JSON.parse(app.texts("id:liquid")[0]);
    expect(Object.keys(styles)).toHaveLength(9);
    for (const [name, style] of Object.entries(styles)) {
      expect([name, style.backgroundColor]).toEqual([name, "transparent"]);
      expect([name, /^(regular|clear)( interactive)?$/.test(style.glassEffect ?? "")]).toEqual([name, true]);
      if (name === "new messages" || name.startsWith("merg")) expect([name, alphaOf(style.glassTintColor) <= MAX_COLOR_TINT]).toEqual([name, true]);
      expect([name, alphaOf(style.glassTintColor) <= (name.startsWith("send") ? MAX_SEND_TINT : MAX_TINT)]).toEqual([name, true]);
    }
  });

  test("before Liquid Glass, a blur shows through the fill", async () => {
    const app = await open("./fixtures/glass.tsx", { platform: "ios", colorScheme });
    const styles: Styles = JSON.parse(app.texts("id:blur")[0]);
    expect(Object.keys(styles)).toHaveLength(7);
    for (const [name, style] of Object.entries(styles)) {
      expect([name, /blur\(/.test(style.backdropFilter ?? "")]).toEqual([name, true]);
      expect([name, alphaOf(style.backgroundColor) <= MAX_BLUR_FILL]).toEqual([name, true]);
    }
  });

  test("a desktop menu has an edge and a lift, on glass too", async () => {
    const app = await open("./fixtures/glass.tsx", { platform: "macos", colorScheme, height: 4000 }); // its text is below the long ones
    const styles: Styles = JSON.parse(app.texts("id:menu")[0]);
    expect(styles.liquid.glassEffect).toBe("regular");
    expect(styles.liquid.backgroundColor).toBe("transparent");
    for (const [name, style] of Object.entries(styles)) {
      // One layer draws the edge, another, blurred, lifts the menu off the page.
      expect([name, /^0 0 (0 0\.5|1)px /.test(style.boxShadow ?? "")]).toEqual([name, true]);
      expect([name, /, 0 \d+px [1-9]\d+px /.test(style.boxShadow ?? "")]).toEqual([name, true]);
    }
  });

  test("on Windows a button is a plain fill with an even edge", async () => {
    const app = await open("./fixtures/glass.tsx", { platform: "windows", colorScheme, height: 4000 });
    const buttons: Record<string, { rest: Styles[string]; hover?: Styles[string]; press?: Styles[string] }> = JSON.parse(app.texts("id:buttons")[0]);
    expect(Object.keys(buttons)).toHaveLength(7);
    for (const [name, { rest, hover, press }] of Object.entries(buttons)) {
      // A blur there picks up the button's own shadow and the color of the button beside it.
      expect([name, rest.backdropFilter, rest.glassEffect]).toEqual([name, undefined, undefined]);
      // No lit top edge (a white crescent along the corners) and no drop shadow under a see-through fill.
      expect([name, name === "primary" ? rest.boxShadow === "none" : /^inset 0 0 0 1px [^)]+\)$/.test(rest.boxShadow ?? "")]).toEqual([name, true]);
      expect([name, new Set([rest.backgroundColor, hover?.backgroundColor, press?.backgroundColor]).size]).toEqual([name, 3]);
    }
    const floating: Styles = JSON.parse(app.texts("id:floating")[0]);
    for (const [name, style] of Object.entries(floating)) {
      expect([name, /blur\(/.test(style.backdropFilter ?? ""), /inset 0 -?1px/.test(style.boxShadow ?? "")]).toEqual([name, true, false]);
    }
  });

  for (const platform of ["ios", "macos", "android", "web"] as const) test(`buttons keep their own look (${platform})`, async () => {
    const app = await open("./fixtures/glass.tsx", { platform, colorScheme, height: 4000 });
    const buttons: Record<string, { rest: Styles[string]; hover?: unknown; press?: unknown }> = JSON.parse(app.texts("id:buttons")[0]);
    for (const [name, { rest, hover, press }] of Object.entries(buttons)) {
      // The system has no version here: Apple's and a browser's draw the blur, an old Android the plain fill.
      expect([name, /blur\(/.test(rest.backdropFilter ?? ""), !hover && !press]).toEqual([name, platform !== "android", platform !== "android"]);
    }
  });

  test("Merge in a message is the glass button", async () => {
    const app = await open("../App.tsx", { storage: { "hub.url": "http://demo", "hub.token": "demo" }, width: 390, height: 800, platform: "ios", colorScheme });
    const merge = "id:msg-pr-merge-nsh#8625";
    await app.waitFor(merge, { timeout: 15000 });
    const fill = alphaOf(app.viewStyle(merge)?.backgroundColor); // the system has no version here, so it is the blur
    expect(fill > 0 && fill <= 0.3).toBe(true);
  });

  for (const platform of ["ios", "macos", "android"] as const) test(`the chat page uses them as they are (${platform})`, async () => {
    const url = "http://hub.test:8787";
    const at = (i: number) => new Date(Date.now() - (300 - i) * 1000).toISOString();
    const events = Array.from({ length: 80 }, (_, i) => ({ id: `m${i}`, ts: at(i), from: "agent", kind: "notice", text: `Message ${i}` }));
    const later: unknown[] = [];
    const app = await open("../App.tsx", {
      storage: { "hub.url": url, "hub.token": "tok" }, width: 390, height: 800, platform, colorScheme,
      network: {
        [`GET ${url}/api/feed`]: { body: { events } },
        [`GET ${url}/api/feed?*`]: () => ({ body: { events: later.splice(0) } }),
        [`GET ${url}/api/status`]: { body: { tasks: {}, active: [], decisions: [], recent: [], hosts: [] } },
      },
    });
    // The system has no version here, so iOS and macOS draw the blur and Android the solid fill.
    const seeThrough = (selector: string) => {
      const fill = alphaOf(app.viewStyle(selector)?.backgroundColor);
      return platform === "android" ? fill === 1 : fill > 0 && fill <= MAX_BLUR_FILL;
    };
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("Message")));
    expect(seeThrough("id:composer-box")).toBe(true);
    await app.type("id:composer", "Hi");
    expect(seeThrough("id:composer-box")).toBe(true);

    await app.wait(300); // let the first scroll to the end settle
    await app.scroll("id:timeline", -400);
    await app.waitFor("id:to-end");
    expect(seeThrough("id:to-end")).toBe(true);
    later.push({ id: "new", ts: new Date().toISOString(), from: "agent", kind: "notice", text: "New" });
    await app.waitFor("1 new message", { timeout: 10000 });
    expect(seeThrough("id:to-end")).toBe(true);
  });
});
