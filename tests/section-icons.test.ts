import { expect, test } from "nsh/test";
import { washedGlyph } from "../src/ui/icons";

test("a section's icon has a wash of its color inside, and stays a line glyph", () => {
  for (const name of ["bell", "users", "routine", "layers", "square-terminal", "components", "key", "chat", "photos", "package", "scroll", "user", "globe", "heart", "settings"] as const) {
    const svg = decodeURIComponent(washedGlyph(name));
    expect([name, svg.includes("fill='currentColor' fill-opacity='0.2'/>")]).toEqual([name, true]);
    expect([name, svg.includes("fill='none'")]).toEqual([name, true]);
  }
  expect(decodeURIComponent(washedGlyph("hash")).includes("fill-opacity")).toBe(false); // no closed shape to fill
});
