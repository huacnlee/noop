import { describe, expect, open, test } from "nsh/test";

describe("FormSheet", () => {
  test("the fields of a form that opens with the keyboard up end above the keyboard", async () => {
    const app = await open("./fixtures/form-sheet.tsx", { width: 390, height: 844, platform: "ios", keyboardHeight: 330 });
    await app.waitFor("id:first");
    await app.type("id:first", "a"); // the keyboard is up
    const box = () => app.layout("id:form-scroll")!;
    await app.waitUntil(() => box().y + box().height <= 844 - 330);
    expect(box().height).toBeGreaterThan(300);
  });
});
