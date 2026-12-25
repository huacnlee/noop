// A Codex weekly wall told the owner "back around 15:40" for a reset two days out (2026-12-08): the notice names the day.
import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportFailure, type Account } from "../src/accounts";
import { HOME_DIR, P } from "../src/core";
import * as notifications from "../src/notify";

test("a quota notice for a reset on another day names that day", async () => {
  mkdirSync(P("journal"), { recursive: true });
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  try {
    const a: Account = { cli: "codex", name: "weekly", dir: join(P(), "no-codex-home") };
    const reset = new Date(Date.now() + 2 * 86_400_000);
    const h = reset.getHours();
    const at = `${reset.toLocaleString("en-US", { month: "short" })} ${reset.getDate()}th, ${reset.getFullYear()} ${h % 12 || 12}:05 ${h < 12 ? "AM" : "PM"}`;
    await reportFailure(a, "quota", `You've hit your usage limit. Upgrade to Pro or try again at ${at}.`, {} as any);
    const text = String(notify.mock.calls.at(-1)?.[0]);
    const days = ["en-US", "zh-CN"].map((loc) => reset.toLocaleDateString(loc, { month: "short", day: "numeric" }));
    expect(days.some((d) => text.includes(d))).toBe(true);
  } finally {
    notify.mockRestore();
  }
});

test("the quota notice describes a cooldown and conditional fallback", async () => {
  mkdirSync(P("journal"), { recursive: true });
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  const which = spyOn(Bun, "which").mockImplementation((cli) => cli === "claude" ? "/test/bin/claude" : null);
  try {
    const codex: Account = { cli: "codex", name: "no-credits", dir: join(P(), "no-credits") };
    const claude: Account = { cli: "claude", name: "available", dir: join(P(), "available") };
    const cfg = { accounts: [codex, claude], clis: { preference: ["codex", "claude"], agents: { "chief-of-staff": ["codex"] } } };
    await reportFailure(codex, "quota", "You've hit your usage limit.", cfg);
    const text = String(notify.mock.calls.at(-1)?.[0]);
    expect(text).toMatch(/(?:on cooldown until |账号冷却至 ).*\d{2}:\d{2}/);
    expect(text).toMatch(/can use claude where the member's CLI settings allow it|其他可用选项为 claude，任务仍按角色配置分配/);
  } finally {
    which.mockRestore();
    notify.mockRestore();
  }
});

// Expire an account's cooldown as an hour passing would, so the next failure starts a new episode.
function expire(a: Account) {
  const file = join(HOME_DIR, "accounts", "state.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  const st = s.accounts[`${a.cli}-${a.name}`], past = new Date(Date.now() - 60_000).toISOString();
  // A notice told for that cooldown names it: move both, or two failures in the same millisecond look like one episode.
  if (st.told === st.cooldown_until) st.told = past;
  st.cooldown_until = past;
  writeFileSync(file, JSON.stringify(s));
}

// A Codex workspace out of credits was retried every hour, and each retry told the owner it would be "back around
// HH:MM" an hour later: six notices in 16 hours on 2026-12-25 for a wall only a refill lifts.
test("a credits wall is told once a day, not after every hourly retry", async () => {
  mkdirSync(P("journal"), { recursive: true });
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  const which = spyOn(Bun, "which").mockImplementation((cli) => cli === "claude" ? "/test/bin/claude" : null);
  try {
    const codex: Account = { cli: "codex", name: "credits-daily", dir: join(P(), "credits-daily") };
    const claude: Account = { cli: "claude", name: "available", dir: join(P(), "available") };
    const cfg = { accounts: [codex, claude], clis: { preference: ["codex", "claude"], agents: { "chief-of-staff": ["codex"] } } };
    const wall = "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.";
    await reportFailure(codex, "quota", wall, cfg);
    expire(codex);
    await reportFailure(codex, "quota", wall, cfg);
    expect(notify).toHaveBeenCalledTimes(1);
    const text = String(notify.mock.calls[0]?.[0]);
    expect(text).toMatch(/out of credits\. Waiting will not bring it back|额度已用完，等待不会恢复/);
    expect(text).not.toMatch(/on cooldown until|冷却至/);
    expect(text).toMatch(/can use claude where the member's CLI settings allow it|其他可用选项为 claude，任务仍按角色配置分配/);
  } finally {
    which.mockRestore();
    notify.mockRestore();
  }
});

test("a timed wall is still told again in its next cooldown episode", async () => {
  mkdirSync(P("journal"), { recursive: true });
  const notify = spyOn(notifications, "notify").mockResolvedValue([]);
  try {
    const codex: Account = { cli: "codex", name: "timed-episodes", dir: join(P(), "timed-episodes") };
    await reportFailure(codex, "quota", "You've hit your usage limit.", {} as any);
    expire(codex);
    await reportFailure(codex, "quota", "You've hit your usage limit.", {} as any);
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    notify.mockRestore();
  }
});
