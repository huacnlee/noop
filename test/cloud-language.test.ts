// HUB_LANG is a Worker secret, so the Worker's own text used to follow [owner] language only at the next `noop cloud deploy`.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_DIR, P } from "../src/core";
import { syncWorkerLanguage, workerLang } from "../src/cloud";
import { L as workerL, followEnv, hostLanguage, resetLang } from "../cloud/src/i18n";

const HAN = /\p{Script=Han}/u;
// a fake `bunx wrangler`: records each call and the JSON on its stdin, then fails or passes as FAKE_BUNX_EXIT says
const bin = mkdtempSync(join(tmpdir(), "noop-wrangler-"));
const calls = join(bin, "calls"), stdin = join(bin, "stdin");
writeFileSync(join(bin, "bunx"), `#!/bin/sh
printf '%s\\n' "$(basename "$PWD") $*" >> ${calls}
cat >> ${stdin}; printf '\\n' >> ${stdin}
echo "not logged in" >&2
exit "\${FAKE_BUNX_EXIT:-0}"
`);
chmodSync(join(bin, "bunx"), 0o755);
// a stand-in Worker: records the notice for its running instance, and answers 200, or 404 like one not redeployed yet
let heard: { path: string; method: string; auth: string; body: string } | null = null, workerStatus = 200;
const worker = Bun.serve({
  port: 0,
  async fetch(req) {
    heard = { path: new URL(req.url).pathname, method: req.method, auth: req.headers.get("authorization") ?? "", body: await req.text() };
    return Response.json(workerStatus === 200 ? { ok: true } : { error: "not found" }, { status: workerStatus });
  },
});
const WORKER = `http://127.0.0.1:${worker.port}`;
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
const record = () => { try { return JSON.parse(readFileSync(join(HOME_DIR, "cloud-lang.json"), "utf8")); } catch { return undefined; } };
const journal = () => (existsSync(P("journal")) ? readdirSync(P("journal")).flatMap((f) => lines(P("journal", f))) : []);
const setLanguage = (language?: string) => {
  mkdirSync(P("journal"), { recursive: true }); // the daemon's start creates it; journal() only appends
  mkdirSync(P(), { recursive: true });
  writeFileSync(P("config.toml"), `[owner]\nname = "Sabin"\n${language ? `language = "${language}"\n` : ""}[cloud]\nurl = "${WORKER}"\nname = "myhub"\n[server]\ntoken = "t0ken"\n`);
};
const PATH = process.env.PATH;
beforeEach(() => {
  process.env.PATH = `${bin}:${PATH}`; delete process.env.FAKE_BUNX_EXIT; workerStatus = 200; heard = null;
  for (const f of [calls, stdin, P("journal")]) rmSync(f, { force: true, recursive: true });
});
afterEach(() => { process.env.PATH = PATH; resetLang(); rmSync(P("config.toml"), { force: true }); rmSync(join(HOME_DIR, "cloud-lang.json"), { force: true, recursive: true }); });
afterAll(() => worker.stop(true));

test("the Worker's language is the rule it applies to HUB_LANG: en is English, anything else Chinese", () => {
  expect(workerLang("en")).toBe("en");
  expect(workerLang("EN-us")).toBe("en");
  expect(workerLang("zh-CN")).toBe("zh");
  expect(workerLang("")).toBe("zh");
  expect(workerLang(undefined)).toBe("zh");
});

test("the running Worker switches when the host tells it its language, and keeps that against its start-time secret", async () => {
  followEnv("en");
  expect(workerL("a", "b")).toBe("a");
  expect(hostLanguage({ language: "zh" }).status).toBe(200);
  expect(workerL("a", "b")).toBe("b");
  followEnv("en"); // the next request's entry point: the isolate's env is the old secret, the host's word wins
  expect(workerL("a", "b")).toBe("b");
  expect(hostLanguage({ language: "en" }).status).toBe(200);
  followEnv("zh");
  expect(workerL("a", "b")).toBe("a"); // switched again: still the host's word
  expect(hostLanguage({}).status).toBe(400); // nothing usable: no change
  expect(hostLanguage(null).status).toBe(400);
  expect(workerL("a", "b")).toBe("a");
  resetLang();
  followEnv("zh"); // a fresh isolate follows the secret it starts with
  expect(workerL("a", "b")).toBe("b");
  // the route is for the machine key only
  const source = await Bun.file(new URL("../cloud/src/index.ts", import.meta.url)).text();
  const at = source.indexOf('"/api/host/language"');
  expect(source.slice(at, at + 220)).toMatch(/^"\/api\/host\/language" && m === "POST"\) \{[^\n]*\n\s*if \(who !== "machine"\) return json\(\{ error: "forbidden" \}, 403\);/);
});

test("a language change re-puts HUB_LANG once, tells the running instance and journals it; an unchanged language and a missing Worker never do", async () => {
  setLanguage("en");
  const st = { retryAt: 0 };
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toEqual(["cloud wrangler secret bulk --name myhub"]); // run in cloud/, where wrangler finds its config
  expect(lines(stdin)).toEqual(['{"HUB_LANG":"en"}']);
  expect(heard).toEqual({ path: "/api/host/language", method: "POST", auth: "Bearer t0ken", body: '{"language":"en"}' });
  expect(record()).toEqual({ url: WORKER, lang: "en" });
  const updated = journal().filter((l) => l.includes("cloud language updated"));
  expect(updated).toHaveLength(1);
  expect(updated[0]).toContain("`box`");
  expect(updated[0]).not.toMatch(HAN);
  heard = null;
  await syncWorkerLanguage("box", st); // the same language again: no second push
  expect(lines(calls)).toHaveLength(1);
  expect(heard).toBeNull();

  setLanguage("zh-CN"); // changed in config.toml, picked up by the next tick
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(2);
  expect(lines(stdin).at(-1)).toBe('{"HUB_LANG":"zh"}');
  expect((heard as { body: string } | null)?.body).toBe('{"language":"zh"}');
  expect(record()).toEqual({ url: WORKER, lang: "zh" });
  expect(journal().filter((l) => l.includes("zh")).length).toBeGreaterThan(0); // journaled in the new language

  writeFileSync(P("config.toml"), '[owner]\nname = "Sabin"\n'); // no [cloud]: nothing is deployed, nothing is pushed
  const n = lines(calls).length;
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(n);
});

test("a Worker not redeployed yet (no route) still gets the secret; the journal says its running instance switches later", async () => {
  setLanguage("en");
  workerStatus = 404;
  await syncWorkerLanguage("box", { retryAt: 0 });
  expect(lines(stdin)).toEqual(['{"HUB_LANG":"en"}']);
  expect(record()).toEqual({ url: WORKER, lang: "en" }); // the secret is what counts: no retry every tick
  const updated = journal().filter((l) => l.includes("cloud language updated"));
  expect(updated).toHaveLength(1);
  expect(updated[0]).toContain("next restarts");
});

test("a failed push is journaled once per language, leaves the record alone and is tried again later", async () => {
  setLanguage("en");
  const st = { retryAt: 0 };
  process.env.FAKE_BUNX_EXIT = "1";
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(1);
  expect(heard).toBeNull(); // nothing to tell: the secret did not change
  expect(record()).toBeUndefined();
  const failed = journal().filter((l) => l.includes("cloud language not updated"));
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain("en");
  expect(failed[0]).toContain("not logged in");
  expect(st.retryAt).toBeGreaterThan(Date.now());

  await syncWorkerLanguage("box", st); // not before the retry time
  expect(lines(calls)).toHaveLength(1);
  st.retryAt = 0;
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(2);
  expect(journal().filter((l) => l.includes("cloud language not updated"))).toHaveLength(1); // the same failure is not repeated

  delete process.env.FAKE_BUNX_EXIT;
  st.retryAt = 0;
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(3);
  expect(record()).toEqual({ url: WORKER, lang: "en" });
  expect(st.retryAt).toBe(0);
  expect(journal().filter((l) => l.includes("cloud language updated: en"))).toHaveLength(1);

  setLanguage(); // the line was removed: back to the Worker's default, pushed as an explicit value
  await syncWorkerLanguage("box", st);
  expect(lines(stdin).at(-1)).toBe('{"HUB_LANG":"zh"}');
  expect(record()).toEqual({ url: WORKER, lang: "zh" });
});

test("a record that cannot be written is a failure too: journaled once, and no re-put every tick", async () => {
  setLanguage("en");
  const st = { retryAt: 0 };
  mkdirSync(join(HOME_DIR, "cloud-lang.json")); // a directory where the file goes: neither read nor write works
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(1);
  expect(heard).toBeNull();
  const failed = journal().filter((l) => l.includes("cloud language not updated to en"));
  expect(failed).toHaveLength(1);
  expect(failed[0]).toContain("could not be written");
  expect(st.retryAt).toBeGreaterThan(Date.now());
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(1); // waits for the retry time instead of pushing the same secret every tick

  rmSync(join(HOME_DIR, "cloud-lang.json"), { recursive: true });
  st.retryAt = 0;
  await syncWorkerLanguage("box", st);
  expect(lines(calls)).toHaveLength(2);
  expect(record()).toEqual({ url: WORKER, lang: "en" });
  expect(heard?.body).toBe('{"language":"en"}');
});
