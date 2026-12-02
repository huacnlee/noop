// Routines every Noop deployment has, defined with the code (not in config.toml) so fixes and new safety checks reach
// every fleet with the next update. A [[routine]] of the same name in config.toml replaces one; the settings page can
// turn one off (settings.json routines.<name>.enabled) like any other routine.

/** The built-in weekly routine (every Noop deployment has it; same-name [[routine]] in config.toml overrides it,
 *  and the settings page can turn it off). Each machine checks itself; the result goes to the owner as the task's result. */
const SECURITY_ROUTINE = {
  name: "security-check",
  every: "weekly MON 09:00",
  scheduler: "each",
  agent: "ops-watcher",
  readonly: true,
  priority: "normal",
  desc: "每周一检查这台电脑的安全状况和 Noop 部署的安全配置，结果发给你",
  prompt: `Weekly security check of THIS computer and of the Noop deployment. Read-only: observe and report, change nothing.
1. Run \`noop security\` and include its output as is (Worker: 2FA, sessions, OAuth clients, owner allow-list, mail, IP allow-list; this machine's Noop files and listening address).
2. Check this computer with read-only commands that fit its OS (skip what doesn't apply, never use sudo or anything that prompts):
   - OS and package updates pending (security ones first); last reboot if a kernel update is waiting
   - firewall on; listening sockets reachable beyond localhost (ss -ltnp / lsof -iTCP -sTCP:LISTEN) and what owns them
   - SSH server: running? PasswordAuthentication / PermitRootLogin; ~/.ssh keys and authorized_keys permissions
   - disk encryption (FileVault / LUKS), screen lock / auto-login
   - recent logins (last / log show) from unexpected places; new launch agents, systemd user units or cron jobs
   - secrets readable by others: ~/.noop, ~/.claude, ~/.codex, ~/.config/gh, ~/.aws, .env files in ~/work (permissions only, never print contents)
3. Write the full report to reports/security/<YYYY-MM-DD>-<host>.md: a verdict line, then findings by risk (high / medium / low), each with the evidence and the exact fix command.
4. Result summary for the owner: one verdict line (e.g. "This machine: 2 high-risk") plus the high-risk items and the report path. If anything is high risk, use needs_decision with options to fix now (as a gated follow-up) or accept; otherwise done.`,
};

/** Weekly usage report: computed from the hub files by code (src/usage-report.ts, no AI run), saved under
 *  reports/usage/ and posted to the main chat so everyone using this Noop can follow how it is used. */
const USAGE_ROUTINE = {
  name: "usage-report",
  kind: "usage-report",
  every: "weekly MON 09:00",
  scheduler: "primary",
  desc: "每周一汇总上周的使用情况（任务、PR、Agent 时长、决策、额度），和前一周对比，发到主会话",
};

/** Optional Slack watch (off by default; turn it on in Settings → Routines). It needs no Slack app or bot token in Noop:
 *  the agent uses the Slack tools that the machine's Claude Code or Codex already has (a claude.ai Slack connector or a
 *  Slack MCP server). Items that need the owner become decision cards with an analysis and a drafted reply; the run that
 *  the owner's answer resumes posts the reply. State lives in the hub, so a later run never asks about the same message twice. */
const SLACK_ROUTINE = {
  name: "slack-watch",
  every: "15m",
  scheduler: "primary",
  agent: "lead",
  priority: "normal",
  enabled: false,
  autorun: true, // off unless the owner turns it on, so its copies need no per-run approval
  desc: "（可选）每 15 分钟用本机 Claude/Codex 已接入的 Slack 查看找你的消息：需要你处理的发决策卡并附建议回复，确认后代你回复；有先例的常规问题直接答复",
  prompt: `Slack watch: find what in the owner's Slack needs the owner, and bring it to them like a chief of staff.

Use the Slack tools this CLI already has (a claude.ai Slack connector or a Slack MCP server; tool names usually contain "slack"). Noop holds no Slack token. If no Slack tool is available, do nothing else: return done with the summary "Slack is not connected on this machine: connect Slack in Claude Code (/mcp) or Codex, or turn off the slack-watch routine", and add the lesson once.

State file: reports/slack-watch/state.json in the hub, { "since": "<ISO time of the last scan>", "seen": { "<channel>:<thread ts>": { "status": "asked" | "answered" | "skipped" | "handled-elsewhere", "card": "<D id or empty>", "at": "<ISO>" } } }. Create it on the first run with since = 24 hours ago. Keep at most 500 entries (drop the oldest), and update it before you return.

1. Collect messages newer than "since": direct messages to the owner, @mentions of the owner, and replies in threads the owner took part in. Ignore bots, the owner's own messages, and threads already in "seen" unless they have a new message from someone else.
2. For each remaining thread, read the whole thread, then decide:
   - Already answered by the owner in Slack → mark "handled-elsewhere", nothing else.
   - FYI, chatter, or nothing to do → mark "skipped".
   - Answerable from facts the fleet holds (state of a PR, issue, release, task or CI run; where a document is), with no commitment on the owner's behalf → check the facts first (gh, the hub), reply in the thread yourself, end the reply with the line "— sent by Noop for the owner", and mark "answered". Same for a question whose kind already has an owner precedent in decisions/closed or memory.
   - Everything else needs the owner: an approval, a commitment, a date, an opinion, money, access, people, anything external or that you are unsure about (> 30%). Do not reply in Slack.
3. For the threads that need the owner, return needs_decision for the most important one only (one card per question; the rest wait for the next run, keep them unmarked). The summary carries who asked, where (link to the message), what they need, the relevant facts you checked, and your analysis. Options: "A: <drafted reply, in the language of the thread>" (recommended), "B: <alternative reply>" when there is a real alternative, and "C: 不回复，我自己处理". Record the thread as "asked" with the card id.
4. When this task is resumed with the owner's answer: post the chosen reply (or the owner's own wording) in that thread, ending with "— sent by Noop for the owner", mark it "answered" and return done. For C mark "handled-elsewhere" and send nothing. Before posting, re-read the thread: if the owner already replied there, send nothing.

Never send DMs to new people, never post in a channel or thread other than the one asked in, never react on the owner's behalf beyond the reply chosen, never paste secrets, tokens or private hub content into Slack. When nothing needs the owner, return done with one line (e.g. "Slack: 3 new threads, 1 answered, 2 skipped").`,
};

export const BUILTIN_ROUTINES: Record<string, unknown>[] = [SECURITY_ROUTINE, USAGE_ROUTINE, SLACK_ROUTINE];
