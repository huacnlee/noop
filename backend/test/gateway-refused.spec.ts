// An API gateway behind an IP allow-list answers a machine outside the company network with a bare 403 (T-J1006).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { accounts, classify, classifyFor, gatewayRefused, onAccounts, usable } from "../src/accounts";
import { HOME_DIR, P } from "../src/core";
import { _resetSecretCache, sharedSecrets } from "../src/secrets";

const cfg = { server: { token: "t" }, cloud: { url: "http://hub.test" }, accounts: [], clis: { preference: ["claude"] }, claude_accounts: { api: { priority: 9 } } } as any;
const reset = () => { _resetSecretCache(); rmSync(join(HOME_DIR, "accounts", "state.json"), { force: true }); };
beforeEach(async () => {
  reset();
  mkdirSync(P("journal"), { recursive: true });
  await sharedSecrets(cfg, (async () => Response.json({ values: { CLAUDE_CODE_OAUTH_TOKEN: "o", ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "https://gw.example" } })) as any);
});
afterEach(reset);

const out = "API Error: 403 Forbidden\n[exit 1] ⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth source is set";
const named = (n: string) => accounts(cfg, "claude").find((a) => a.name === n)!;

test("a bare 403 fails over on a gateway account only", () => {
  expect(classify(out)).toBeNull();
  expect(classifyFor(named("api"), out)).toBe("auth");
  expect(classifyFor(named("default"), out)).toBeNull(); // a direct login: no login link for a 403
  expect(classifyFor(named("api"), "tests failed: 3 of 40")).toBeNull();
  expect(classifyFor(named("api"), "You've hit your usage limit")).toBe("quota");
});

test("a 403 that gives a reason, or a refused network, is not the gateway's allow-list", () => {
  expect(gatewayRefused(JSON.stringify({ result: "API Error: 403 Forbidden" }))).toBe(true);
  expect(gatewayRefused("API Error: 403 Forbidden: model not allowed")).toBe(false);
  expect(gatewayRefused("unexpected status 403 Forbidden: forbidden")).toBe(false);
  expect(gatewayRefused("API Error: 403 Forbidden\nthe reply came from a network proxy, not Anthropic")).toBe(false);
});

test("the refused gateway is parked and the next account runs", async () => {
  const api = named("api"), tried: string[] = [];
  const res = await onAccounts(cfg, "claude", async (a) => {
    tried.push(a.name);
    return a.name === "api" ? { result: null, output: out } : { result: "ok", output: "" };
  });
  expect(tried).toEqual(["api", "default"]);
  expect(res).toBe("ok");
  expect(usable(api)).toBe(false);
});
