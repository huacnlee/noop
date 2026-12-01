import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { promptStdin } from "../src/core";

// A Blob stdin is written from the event loop: a daemon busy in synchronous work left Claude's pipe empty past its
// 3s wait ("Input must be provided either through stdin ..."). The prompt file is readable however busy we are.
test("the prompt reaches the child while the event loop is blocked, and leaves no file behind", async () => {
  const text = "x".repeat(200_000);
  const input = promptStdin(text);
  const p = Bun.spawn(["sh", "-c", "perl -e 'use IO::Select; print IO::Select->new(\\*STDIN)->can_read(0.5) ? \"ready \" : \"empty \"'; wc -c"], { stdin: input.stdin, stdout: "pipe" });
  input.done();
  const t = Date.now(); while (Date.now() - t < 1000) {} // the event loop does nothing meanwhile
  expect((await new Response(p.stdout).text()).trim().replace(/\s+/g, " ")).toBe("ready 200000");
  expect(existsSync((input.stdin as any).name)).toBe(false);
});
