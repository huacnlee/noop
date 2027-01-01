// GitHub PRs workspace engine (runs on primary host):
// - Single batched GraphQL fetch across configured repos + author:@me + review-requested:@me (zero REST loops).
// - Authoritative review status from real GitHub reviews + trusted local `reviews/` ledger (never trusts spoofable labels).
// - Extracts Public API change & zero-regression performance signals from both the ledger and PR body.
// - Owner explicit merge pinned to `--match-head-commit` (never blocked on pending CI) + auto-withdraws pure merge cards.
//   A request is kept until the PR is merged (merge-queue.ts): retries, conflicts and base-branch updates need no second press.
// - Owner state override (GitHub review/comment + label sync + local ledger entry so sweeps never flip it back).
// - Token-saving agent dispatch for conflicts (zero-token git merge-tree preflight + T-16383 hold-until-merged),
//   stale Request Changes (>7d follow-up / close evaluation), review, and CI fixes.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  PrActionKind,
  PrCheck,
  PrDiscussionItem,
  PrItem,
  PrLedgerEntry,
  PrLinkedTask,
  PrMergeMethod,
  PrOp,
  PrPrivateReport,
  PrReviewComment,
  PrReviewSource,
  PrReviewStatus,
  PrRiskFlags,
  PrSnapshot,
  PrStoryItem,
} from "../../src/state/prs";
import { coversPrAction, prExcerpt, prLedgerRejection, sortPrs, STALE_RC_DAYS } from "../../src/state/prs";
import { parseTaskBody, prLinks, taskPrs } from "../cloud/src/tools";
import { type Cfg, L, P, _commitPush, fileId, hostName, journal, list, loadConfig, locked, newTask, now, readDoc, writeDoc } from "./core";
import { agentMergeRepos } from "./merge";
import {
  type MergeEntry, classifyRefusal, dropMergeEntry, headChange, mergeEntries, mergeEntry, mergeRequestView, putMergeEntry,
  resetMergeQueueForTest, retryDelayMs,
} from "./merge-queue";
import { mergeCardPrs } from "./waits";
import { localCheckout, workspaceRoot } from "./workspaces";

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const MERGE_METHODS = new Set<PrMergeMethod>(["squash", "merge", "rebase"]);
const REFRESH_COOLDOWN_MS = 15_000;
const AUTO_REFRESH_MS = 10 * 60_000;
const MAX_OPS = 20;

export type GhRunner = (args: string[]) => Promise<{ code: number; out: string; err: string }>;
export type GitRunner = (cwd: string, args: string[]) => Promise<{ code: number; out: string; err: string }>;

/** Runs a command that may talk to the network. It always answers: one stalled connection must not stop what waits behind it. */
export async function runBounded(cmd: string[], ms: number, cwd?: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ code: number; out: string; err: string }>((done) => {
    timer = setTimeout(() => {
      p.kill(); // a helper it started may hold the pipes open, so their end is not waited for
      done({ code: 124, out: "", err: `${cmd.slice(0, 3).join(" ")} timed out after ${ms / 1000} s` });
    }, ms);
  });
  const ended = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).then(([out, err, code]) => ({ code, out, err }));
  try { return await Promise.race([ended, late]); } finally { clearTimeout(timer); }
}

export async function defaultGh(args: string[]): Promise<{ code: number; out: string; err: string }> {
  if (!Bun.which("gh")) return { code: 127, out: "", err: "gh CLI not found" };
  return runBounded(["gh", ...args], args[0] === "repo" ? 15 * 60_000 : 2 * 60_000);
}

const defaultGit = (cwd: string, args: string[]) => runBounded(["git", ...args], 5 * 60_000, cwd);

let ghExec: GhRunner = defaultGh;
let gitExec: GitRunner = defaultGit;

// Fast direct GitHub GraphQL over Bun's persistent HTTP/2 keep-alive pool (avoids spawning `gh` per request).
let cachedGhToken = "";
let cachedGhTokenAt = 0;

async function resolveGithubToken(): Promise<string> {
  const envTok = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envTok) return envTok.trim();
  if (cachedGhToken && Date.now() - cachedGhTokenAt < 10 * 60_000) return cachedGhToken;
  const r = await defaultGh(["auth", "token"]);
  if (r.code === 0 && r.out.trim()) {
    cachedGhToken = r.out.trim();
    cachedGhTokenAt = Date.now();
    return cachedGhToken;
  }
  return "";
}

async function runGraphql(query: string): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  // In unit tests with a custom runner, always go through ghExec.
  if (ghExec !== defaultGh) {
    const r = await ghExec(["api", "graphql", "-f", `query=${query}`]);
    if (r.code !== 0) return { ok: false, error: (r.err || r.out || "gh graphql failed").trim().slice(0, 200) };
    try {
      const parsed = JSON.parse(r.out);
      return { ok: true, data: parsed?.data ?? {} };
    } catch {
      return { ok: false, error: "invalid GraphQL JSON" };
    }
  }

  const token = await resolveGithubToken();
  if (token) {
    let lastErr = "GitHub GraphQL failed";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch("https://api.github.com/graphql", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "User-Agent": "noop-prs",
          },
          body: JSON.stringify({ query }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 401) {
          cachedGhToken = "";
          cachedGhTokenAt = 0;
        }
        if (res.ok) {
          const parsed = (await res.json()) as { data?: any; errors?: Array<{ message?: string }> };
          if (parsed?.data) return { ok: true, data: parsed.data };
          lastErr = (parsed?.errors?.[0]?.message ?? "GraphQL returned no data").slice(0, 200);
          return { ok: false, error: lastErr };
        }
        lastErr = `GitHub GraphQL HTTP ${res.status}`;
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        return { ok: false, error: lastErr };
      } catch (e) {
        lastErr = e instanceof Error ? e.message.slice(0, 200) : String(e);
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
      }
    }
    return { ok: false, error: lastErr };
  }

  // Fallback to `gh api graphql` if no token could be resolved directly.
  const r = await defaultGh(["api", "graphql", "-f", `query=${query}`]);
  if (r.code !== 0) return { ok: false, error: (r.err || r.out || "gh graphql failed").trim().slice(0, 200) };
  try {
    const parsed = JSON.parse(r.out);
    return { ok: true, data: parsed?.data ?? {} };
  } catch {
    return { ok: false, error: "invalid GraphQL JSON" };
  }
}
export function setPrRunners(r: { gh?: GhRunner; git?: GitRunner }) {
  ghExec = r.gh ?? defaultGh;
  gitExec = r.git ?? defaultGit;
}

// ------------------------------------------------------------------ repo discovery

/** Extracts owner/repo pairs from memory/projects.md (Core table and explicit GitHub links). */
export function parseProjectRepos(md: string): string[] {
  const out = new Set<string>();
  for (const line of md.split("\n")) {
    // Table rows like: | longbridge/nsh | ~/work/nsh | ... |
    const tableCell = line.match(/^\|\s*([\w.-]+\/[\w.-]+)\s*\|/);
    if (tableCell && REPO_RE.test(tableCell[1]) && !tableCell[1].startsWith("~/")) out.add(tableCell[1].toLowerCase());
    for (const m of line.matchAll(/github\.com\/([\w.-]+\/[\w.-]+?)(?:[/?#)\s]|$)/gi)) {
      const repo = m[1].replace(/\.git$/i, "").toLowerCase();
      if (REPO_RE.test(repo)) out.add(repo);
    }
  }
  return [...out];
}

/** Configured repositories to monitor for open PRs.
 *  Once the owner explicitly saves `github.repos` in Settings (including deleting repos), treat that array as authoritative
 *  so removed repos never come back from `memory/projects.md` or `[gates].agent_merge`. Auto-discover only before first save. */
export function configuredPrRepos(cfg: Cfg): string[] {
  if (Array.isArray(cfg.github?.repos)) {
    const clean = (cfg.github.repos as unknown[]).map((r) => String(r).trim().toLowerCase()).filter((r) => REPO_RE.test(r));
    return [...new Set(clean)];
  }
  const projectsFile = P("memory", "projects.md");
  const fromProjects = existsSync(projectsFile) ? parseProjectRepos(readFileSync(projectsFile, "utf8")) : [];
  const fromGates = agentMergeRepos(cfg);
  return [...new Set([...fromProjects, ...fromGates])];
}

export function defaultMergeMethodOf(cfg: Cfg): PrMergeMethod {
  const m = String(cfg.github?.default_merge_method ?? "squash").toLowerCase() as PrMergeMethod;
  return MERGE_METHODS.has(m) ? m : "squash";
}

// ------------------------------------------------------------------ ledger & risk parsing

/** Ledger file path for a PR: `reviews/<owner>__<repo>#<number>.md`. */
export function ledgerPath(repo: string, number: number): string {
  return P("reviews", `${repo.replace("/", "__")}#${number}.md`);
}

function readLedgerFile(repo: string, number: number): string | null {
  const fp = ledgerPath(repo, number);
  return existsSync(fp) ? readFileSync(fp, "utf8") : null;
}

function shaMatches(recorded: string | undefined, current: string): boolean {
  if (!recorded || !current) return false;
  const a = recorded.toLowerCase(), b = current.toLowerCase();
  return a.length >= 7 && (b.startsWith(a) || a.startsWith(b));
}

/** Ways a review says the public API stays as it is: "No new public API", "Public API: none", "no source/API change", "无公开 API 变化", "公开 API 不变". */
const NO_API_RE = new RegExp([
  String.raw`\b(?:no|without)\s+(?:(?:any|new|added|other|further|additional|app-facing)\s+)*(?:[\w-]+\s*\/\s*)*(?:public\s+api|api|pub\s+(?:name|item)s?)\b`,
  String.raw`\bapi\b[^\n:：]{0,24}[:：]\s*\**\s*(?:none\b(?!\s+of)|no(?=\s*(?:$|[\n.,;(—-]|changes?\b|new\b|additions?\b))|n\/a|unchanged|无|没有)`,
  String.raw`\bapi\s+(?:is\s+|stays\s+)?unchanged\b|\bapi\s+does\s+not\s+change\b`,
  String.raw`(?:无|没有|未)(?:新增|新的|新|变更|改动|改变|增加|引入|涉及|任何|公开|对外|public|[\s/、或])*api`,
  String.raw`不(?:涉及|改变|影响)(?:任何|公开|对外|public|\s)*api`,
  String.raw`api\s*(?:不变|没变|没有变|无变|未变)`,
].join("|"), "i");
const API_CHANGE_RE = /\bpublic\s+api\b|\bnew\s+pub\b|\bapi\s+(?:card|shape|change|addition|breaking)\b|新增\s*(?:public\s*)?api|公开\s*api/i;
const PERF_REGRESSION_RE = /(?:important\s*\(perf|important:[^\n]*\+\d+(?:\.\d+)?\s*%|regression|slower|性能回退|变慢|zero\s+regression|not\s+accepted|costs?\s*\+|peak\s+memory|instructions\s*\+|could\s+not\s+measure|未实测)/i;
/** Words that match PERF_REGRESSION_RE and report no slowdown: a "regression test", "not a regression", "没有变慢". */
const PERF_HARMLESS_RE = /\bregression[\s-]+(?:pixel\s+)?(?:tests?|fixtures?|coverage)\b|\bnot\s+a\s+regression\b|\bzero[\s-]+regression\s+rule\b|\b(?:not|no(?:\s+(?:case|row|shape|file)s?)?)\s+slower\b|\bpeak\s+memory\s+(?:is\s+)?(?:equal|unchanged|the\s+same|level|at\s+or\s+below)\b|(?:无|没有|未见?)(?:任何|场景|性能|\s)*(?:变慢|回退)/gi;
const PERF_CLEAN_RE = /\b0\s+of\s+\d+\s+files?\s+slower\b|\ball\s+shapes\s*[≤<=]\s*main\b|无性能回退|no\s+(?:perf(?:ormance)?\s+)?regression/i;

/** Parse `reviews/<owner>__<repo>#<n>.md` into the latest entry, all rounds, private report paths, and API/perf/security signals. */
export function parseReviewLedger(content: string, currentHeadSha: string): {
  entry?: PrLedgerEntry;
  rounds: PrLedgerEntry[];
  reportPaths: string[];
  risks: PrRiskFlags;
  unreviewedHead?: boolean;
  /** The entry `risks` were read from: an older round says nothing about what a later head changed. */
  latestText?: string;
  /** Decision cards an approval of the current head names. */
  approvedOn: string[];
} {
  const risks: PrRiskFlags = { apiChange: false, perfRegression: false };
  const rawSections = content.split(/^##\s+/m).slice(1);
  if (!rawSections.length) return { rounds: [], reportPaths: [], risks, approvedOn: [] };

  const entries: (PrLedgerEntry & { raw: string })[] = [];
  const reportPaths = new Set<string>();
  let unreviewedHead = false;

  for (const m of content.matchAll(/\b(reports\/[\w./-]+\.m(?:arkdown|d))\b/gi)) reportPaths.add(m[1]);
  for (const m of content.matchAll(/(\/media\/[\w.-]+\.m(?:arkdown|d))\b/gi)) reportPaths.add(m[1]);

  for (const sec of rawSections) {
    const lines = sec.split("\n");
    const head = lines[0]?.trim() ?? "";
    const bodyLines = lines.slice(1).map((l) => l.trim()).filter(Boolean);
    const raw = `${head}\n${bodyLines.join("\n")}`;

    if (/NOT REVIEWED YET/i.test(raw)) unreviewedHead = true;

    const date = head.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? "";
    const taskId = head.match(/\b(T-[A-Z]?\d{3,})\b/)?.[1];
    const headSha = head.match(/\bhead\s+([0-9a-f]{7,40})\b/i)?.[1];
    const roundMatch = head.match(/\bround\s+(\d+)\b/i);
    const round = roundMatch ? Number(roundMatch[1]) : undefined;
    const ownerOverride = /\bowner\s+override\b/i.test(head) || /owner:/i.test(head);

    let verdict: PrLedgerEntry["verdict"] = "note";
    if (/✅|\bApprove(?:d)?\b/i.test(head) && !/replaces the ✅|Request Changes|❌/i.test(head)) verdict = "approve";
    if (/❌|\bRequest Changes\b/i.test(head)) verdict = "changes_requested";
    if (/💡/.test(head)) verdict = "decision";
    // Handle heads like "✅ Approve (replaces Request Changes)" where ✅ is the new verdict
    if (/✅\s*Approve/i.test(head) && !/replaces the ✅/i.test(head)) verdict = "approve";
    if (/❌\s*Request Changes/i.test(head)) verdict = "changes_requested";

    // Prioritize Important / Public API / Scope bullets in the concise summary
    const bullets = bodyLines
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim())
      .filter((l) => !/^security:/i.test(l) && !/^(?:Probes?|Bench|Script):/i.test(l));
    const important = bullets.filter((b) => /^(?:Important|Public API|Scope|Fix ready)/i.test(b));
    const picked = (important.length ? important : bullets).slice(0, 3);
    const summary = (picked.join(" ") || head).slice(0, 500);

    const securityLine = bodyLines.find((l) => /security:/i.test(l));
    if (securityLine) {
      const m = securityLine.match(/security:\s*(.+)$/i);
      if (m) risks.security = m[1].trim().slice(0, 120);
    }

    entries.push({
      date,
      taskId,
      headSha,
      verdict,
      round,
      summary,
      ownerOverride,
      matchesHead: shaMatches(headSha, currentHeadSha),
      raw,
    });
  }

  // Latest decisive entry (or latest entry if none decisive)
  const latest = [...entries].reverse().find((e) => e.verdict !== "note") ?? entries.at(-1);
  const approvedOn = latest?.verdict === "approve" && latest.matchesHead ? [...new Set(latest.raw.match(/\bD-[A-Z]?\d{3,}\b/g) ?? [])] : [];
  if (latest) {
    // The heading names the task, head and verdict, so it can raise a flag but is never the text shown for it.
    const [heading = "", ...lines] = latest.raw.split("\n");
    const saysApi = (l: string) => API_CHANGE_RE.test(l);
    const saysSlower = (l: string) => PERF_REGRESSION_RE.test(l.replace(PERF_HARMLESS_RE, ""));
    const shown = (l?: string) => l?.replace(/^-\s*/, "").trim().slice(0, 140);
    const fixed = lines.some((l) => l.startsWith("- check: ")); // written by `noop pr review`: fixed lines, no guessing from words
    if (fixed) {
      const api = lines.find((l) => l.startsWith("- Public API: ")), lost = lines.find((l) => /^- perf: .* · slower\b/.test(l));
      if (api) { risks.apiChange = true; risks.apiSummary = shown(api); }
      if (lost) { risks.perfRegression = true; risks.perfSummary = shown(lost); }
      latest.raw = `${heading}\n${api ?? "- api: none"}`; // all that `detectBodyRisks` may read out of it
    }
    if (!fixed && !NO_API_RE.test(latest.raw) && [heading, ...lines].some(saysApi)) {
      risks.apiChange = true;
      risks.apiSummary = shown(lines.find(saysApi));
    }
    if (!fixed && !PERF_CLEAN_RE.test(latest.raw) && [heading, ...lines].some(saysSlower)) {
      risks.perfRegression = true;
      risks.perfSummary = shown(lines.find(saysSlower));
    }
    if (latest.matchesHead && !/NOT REVIEWED YET/i.test(latest.raw)) unreviewedHead = false;
  }

  const rounds = entries.map(({ raw: _, ...e }) => e).reverse().slice(0, 6);
  if (!latest) return { rounds, reportPaths: [...reportPaths], risks, unreviewedHead, approvedOn };
  const { raw: latestText, ...entry } = latest;
  return { entry, rounds, reportPaths: [...reportPaths], risks, unreviewedHead, latestText, approvedOn };
}

/** Text of the `## Public API` section of a PR description, up to the next heading of its level or above, "" without one. */
export function apiSectionOf(body: string): string {
  const text = body.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/^```[\s\S]*?^```/gm, (code) => code.replace(/^#/gm, " #"));
  const heading = text.match(/^(#{1,3})\s*Public API[^\n]*\n/im);
  if (!heading) return "";
  const rest = text.slice(heading.index! + heading[0].length);
  const end = rest.search(new RegExp(`^#{1,${heading[1].length}}\\s`, "m"));
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}
const saysSomething = (text: string) => /[\p{L}\p{N}]/u.test(text);
/**
 * What a section says: the text before its first subheading, or without one the text under each ("### Rust", "### TSX").
 * A subheading with nothing under it counts when it is itself a name: "### `Tree::on_press`", not "### `gpui-base`".
 */
function statementsOf(section: string): string[] {
  const [intro, ...groups] = section.split(/^(?=#{2,6}\s)/m);
  if (saysSomething(intro) && !/^#{2,6}\s/.test(intro)) return [intro];
  return (/^#{2,6}\s/.test(intro) ? [intro, ...groups] : groups).flatMap((group) => {
    const [heading, ...lines] = group.split("\n"), text = lines.join("\n");
    return saysSomething(text) ? [text] : /`[^`]*(?:::|[(<.A-Z])[^`]*`/.test(heading) ? [heading.replace(/^#+\s*/, "")] : [];
  });
}
/**
 * The section opens with "None" or the like, and names nothing hidden after it: "None for apps. `x` is new and hidden from the docs".
 * One that goes straight into headings ("### Rust", "### TSX") changes nothing only when that holds under each of them.
 */
export function changesNothing(section: string): boolean {
  if (/doc\(hidden\)|hidden from the docs/i.test(section)) return false;
  return statementsOf(section).every((text) => {
    const first = text.trim().split("\n")[0].replace(/^[-*_`\s]+/, "").trim();
    return NO_API_RE.test(first) || /^(?:none(?:\b|_)(?!\s+of)|n\/a|not applicable|unchanged|no(?:\s+(?:new\s+(?:public\s+)?names?|changes?))?\W*$|无|没有)/i.test(first);
  });
}

/** Also flag a `## Public API` section of the PR body that lists a change, unless the review says there is none. */
export function detectBodyRisks(body: string, base: PrRiskFlags, ledgerText = ""): PrRiskFlags {
  const risks: PrRiskFlags = { ...base };
  const section = apiSectionOf(body);
  // the first line that says something: no subheading, empty bullet, table rule, code fence, or "None" of an earlier group
  const said = statementsOf(section);
  const first = (said.find((text) => !changesNothing(text)) ?? said[0])?.split("\n").find((l) => saysSomething(l) && !/^\s*```/.test(l));
  if (!risks.apiChange && first && !changesNothing(section) && !NO_API_RE.test(ledgerText)) {
    risks.apiChange = true;
    risks.apiSummary = first.replace(/^\s*[-*]\s+/, "").trim().slice(0, 140);
  }
  return risks;
}

// ------------------------------------------------------------------ GraphQL fetch & 2-tier incremental normalization

/** Tier-1 fast index fields: fetches up to 100 open PRs/repo with full `body` (~2.2s, 2 points) so clicking ANY PR renders Description in 0ms; excludes slow commits/mergeable. */
const PR_INDEX_FIELDS = `
  url number state title body isDraft createdAt updatedAt
  baseRefName headRefName headRefOid maintainerCanModify
  additions deletions changedFiles
  reviewDecision
  author { login avatarUrl(size: 64) }
  headRepository { nameWithOwner }
  repository { nameWithOwner squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed }
  labels(first: 10) { nodes { name } }
  latestOpinionatedReviews(last: 5) { nodes { state submittedAt author { login } commit { oid } } }
`;

/** Tier-2 detail fields: hydrated on-demand for discussions & CI checks (~400ms, excludes slow git test-merge `mergeable` which refreshes in background). */
const PR_DETAIL_FIELDS = `
  state body
  reviewThreads(first: 25) { nodes { isResolved comments(last: 6) { nodes { body createdAt path author { login avatarUrl(size: 64) } } } } }
  reviews(last: 15) { nodes { state submittedAt body author { login avatarUrl(size: 64) } } }
  comments(last: 20) { nodes { body createdAt author { login avatarUrl(size: 64) } } }
  commits(last: 1) {
    nodes {
      commit {
        committedDate
        statusCheckRollup {
          state
          contexts(first: 40) {
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }
`;

export function buildPrGraphqlQueries(repos: string[], includePersonal = true): string[] {
  const queries: string[] = [];
  const valid = repos.filter((r) => REPO_RE.test(r));
  // Small chunks of 4 repos run serially (never parallel fan-out) with lightweight Tier-1 index fields + rateLimit telemetry.
  const CHUNK_SIZE = 4;
  const chunks: string[][] = [];
  for (let i = 0; i < valid.length; i += CHUNK_SIZE) chunks.push(valid.slice(i, i + CHUNK_SIZE));
  if (!chunks.length) chunks.push([]);

  chunks.forEach((chunk, idx) => {
    const parts: string[] = ["rateLimit { remaining cost resetAt }"];
    if (idx === 0 && includePersonal) {
      parts.push(`mine: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: 30) { nodes { ... on PullRequest { ${PR_INDEX_FIELDS} } } }`);
      parts.push(`reviewRequested: search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: 30) { nodes { ... on PullRequest { ${PR_INDEX_FIELDS} } } }`);
    }
    chunk.forEach((r, i) => {
      const [owner, name] = r.split("/");
      parts.push(`r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PR_INDEX_FIELDS} } } }`);
    });
    if (parts.length > 1) queries.push(`query { ${parts.join("\n")} }`);
  });
  return queries;
}

function buildPrDetailBatchQuery(batch: { repo: string; number: number }[]): string {
  const parts = ["rateLimit { remaining cost resetAt }"];
  batch.forEach((item, i) => {
    const [owner, name] = item.repo.split("/");
    parts.push(`d${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${item.number}) { number repository { nameWithOwner } ${PR_DETAIL_FIELDS} } }`);
  });
  return `query { ${parts.join("\n")} }`;
}

const GREEN_CHECK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAIL_CHECK = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED", "STALE"]);

export function normalizeCi(rollup: any): PrItem["ci"] {
  const nodes: any[] = rollup?.contexts?.nodes ?? [];
  const checks: PrCheck[] = [];
  let passed = 0, failed = 0, pending = 0;
  for (const c of nodes) {
    if (!c) continue;
    const isStatus = c.__typename === "StatusContext" || typeof c.context === "string";
    const name = String(isStatus ? c.context : c.name ?? "check");
    const url = isStatus ? c.targetUrl : c.detailsUrl;
    const raw = isStatus
      ? String(c.state ?? "").toUpperCase()
      : String(c.status ?? "").toUpperCase() === "COMPLETED"
        ? String(c.conclusion ?? "").toUpperCase()
        : "PENDING";
    let status: PrCheck["status"] = "pending";
    if (raw === "SKIPPED" || raw === "NEUTRAL") status = "skipped";
    else if (GREEN_CHECK.has(raw)) { status = "passed"; passed++; }
    else if (FAIL_CHECK.has(raw)) { status = "failed"; failed++; }
    else { status = "pending"; pending++; }
    checks.push({ name, status, ...(url ? { url } : {}) });
  }
  const total = checks.length;
  const rollupState = String(rollup?.state ?? "").toUpperCase();
  const state: PrItem["ci"]["state"] =
    !total && !rollupState ? "none"
      : failed > 0 || rollupState === "FAILURE" || rollupState === "ERROR" ? "failed"
        : pending > 0 || rollupState === "PENDING" || rollupState === "EXPECTED" ? "pending"
          : total > 0 || rollupState === "SUCCESS" ? "passed" : "none";
  return { state, total, passed, failed, pending, checks };
}

/** Latest meaningful review or Noop verdict comment from GitHub. */
function pickLatestReview(node: any): PrReviewComment | undefined {
  const candidates: PrReviewComment[] = [];
  for (const r of node.reviews?.nodes ?? []) {
    if (!r) continue;
    const body = String(r.body ?? "").trim();
    const state = String(r.state ?? "");
    if (!body && state !== "APPROVED" && state !== "CHANGES_REQUESTED") continue;
    candidates.push({ author: String(r.author?.login ?? ""), state, body: body.slice(0, 1200), at: String(r.submittedAt ?? "") });
  }
  for (const c of node.comments?.nodes ?? []) {
    const body = String(c?.body ?? "").trim();
    if (!body) continue;
    // Include Noop verdict comments (start with ✅ / ❌ / 💡)
    if (/^[✅❌💡]/.test(body)) {
      const state = body.startsWith("✅") ? "APPROVED_COMMENT" : body.startsWith("❌") ? "CHANGES_REQUESTED_COMMENT" : "DECISION_COMMENT";
      candidates.push({ author: String(c.author?.login ?? ""), state, body: body.slice(0, 1200), at: String(c.createdAt ?? "") });
    }
  }
  candidates.sort((a, b) => b.at.localeCompare(a.at));
  return candidates[0];
}

/** All GitHub reviews, PR comments, and inline review thread replies from everyone, strictly newest-first. */
function collectDiscussions(node: any): PrDiscussionItem[] {
  const out: PrDiscussionItem[] = [];
  const seen = new Set<string>();
  const add = (item: PrDiscussionItem) => {
    const key = `${item.author}|${item.at}|${item.body.slice(0, 80)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };
  let seq = 0;
  for (const r of node.reviews?.nodes ?? []) {
    if (!r) continue;
    const body = String(r.body ?? "").trim();
    const state = String(r.state ?? "").toUpperCase();
    if (!body && state !== "APPROVED" && state !== "CHANGES_REQUESTED") continue;
    add({
      id: `rev-${++seq}`,
      kind: "review",
      author: String(r.author?.login ?? "unknown"),
      ...(r.author?.avatarUrl ? { avatarUrl: String(r.author.avatarUrl) } : {}),
      state,
      body: body.slice(0, 2000),
      at: String(r.submittedAt ?? ""),
    });
  }
  for (const c of node.comments?.nodes ?? []) {
    if (!c) continue;
    const body = String(c.body ?? "").trim();
    if (!body) continue;
    const state = body.startsWith("✅") ? "APPROVED" : body.startsWith("❌") ? "CHANGES_REQUESTED" : undefined;
    add({
      id: `cmt-${++seq}`,
      kind: "comment",
      author: String(c.author?.login ?? "unknown"),
      ...(c.author?.avatarUrl ? { avatarUrl: String(c.author.avatarUrl) } : {}),
      ...(state ? { state } : {}),
      body: body.slice(0, 2000),
      at: String(c.createdAt ?? ""),
    });
  }
  for (const t of node.reviewThreads?.nodes ?? []) {
    for (const c of t?.comments?.nodes ?? []) {
      if (!c) continue;
      const body = String(c.body ?? "").trim();
      if (!body) continue;
      add({
        id: `inl-${++seq}`,
        kind: "inline",
        author: String(c.author?.login ?? "unknown"),
        ...(c.author?.avatarUrl ? { avatarUrl: String(c.author.avatarUrl) } : {}),
        path: c.path ? String(c.path) : undefined,
        body: body.slice(0, 1500),
        at: String(c.createdAt ?? ""),
      });
    }
  }
  out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  return out.slice(0, 25);
}

/** Authoritative review status:
 *  1. Owner override in trusted local ledger (matching current head)
 *  2. Real GitHub review state (`reviewDecision` or `latestOpinionatedReviews` from non-authors)
 *  3. Trusted local `reviews/` ledger matching current `headSha` (handles owner's own PRs where GitHub forbids self-approve)
 *  Never trusts the spoofable GitHub `Approved` / `Request Changes` label! */
export function resolveReviewStatus(opts: {
  author: string;
  reviewDecision?: string | null;
  opinionatedReviews?: { state?: string; author?: { login?: string }; submittedAt?: string; commit?: { oid?: string } | null }[];
  labels?: string[];
  ledger?: PrLedgerEntry;
  unreviewedHead?: boolean;
  headSha: string;
}): { status: PrReviewStatus; source: PrReviewSource; stale: boolean; labelUnverified: boolean; reviewedAt?: string } {
  const authorLower = opts.author.toLowerCase();
  const realReviews = (opts.opinionatedReviews ?? []).filter((r) => r && String(r.author?.login ?? "").toLowerCase() !== authorLower);
  const states = realReviews.map((r) => String(r.state ?? "").toUpperCase());
  const latestGhAt = realReviews.map((r) => String(r.submittedAt ?? "")).sort().at(-1);
  const ghDec = String(opts.reviewDecision ?? "").toUpperCase();

  let status: PrReviewStatus = "pending";
  let source: PrReviewSource = "none";
  let reviewedAt = latestGhAt;

  // 1. Owner override on current head wins over everything
  if (opts.ledger?.ownerOverride && opts.ledger.matchesHead) {
    status = opts.ledger.verdict === "approve" ? "approved" : opts.ledger.verdict === "changes_requested" ? "changes_requested" : "needs_decision";
    source = "owner";
    reviewedAt = opts.ledger.date || reviewedAt;
  } else {
    // 2. Real GitHub review state
    const ghChanges = ghDec === "CHANGES_REQUESTED" || (!ghDec && states.includes("CHANGES_REQUESTED"));
    const ghApproved = ghDec === "APPROVED" || (!ghDec && states.includes("APPROVED") && !states.includes("CHANGES_REQUESTED"));

    if (ghChanges) {
      status = "changes_requested";
      source = "github";
    } else if (ghApproved) {
      status = "approved";
      source = "github";
    }

    // 3. Trusted local ledger for current head SHA:
    // - Authoritative for owner's own PRs (GitHub forbids self-approve)
    // - Also catches a newer ❌ or 💡 verdict on the current head even if an older Approve review still sits on GitHub
    if (opts.ledger && opts.ledger.matchesHead && !opts.unreviewedHead) {
      if (opts.ledger.verdict === "changes_requested") {
        status = "changes_requested";
        source = "ledger";
        reviewedAt = opts.ledger.date || reviewedAt;
      } else if (opts.ledger.verdict === "decision") {
        status = "needs_decision";
        source = "ledger";
        reviewedAt = opts.ledger.date || reviewedAt;
      } else if (opts.ledger.verdict === "approve" && status === "pending") {
        status = "approved";
        source = "ledger";
        reviewedAt = opts.ledger.date || reviewedAt;
      }
    }
  }

  // Pushed to since every Request Changes on it: the review has the next move.
  const asked = realReviews.filter((r) => String(r.state ?? "").toUpperCase() === "CHANGES_REQUESTED");
  const answered = status === "changes_requested" && source === "github" && asked.length > 0 && asked.every((r) => r.commit?.oid && r.commit.oid !== opts.headSha);
  const stale = Boolean(
    opts.unreviewedHead || answered ||
    (opts.ledger && opts.ledger.verdict !== "note" && !opts.ledger.matchesHead && source !== "github" && source !== "owner"),
  );
  const hasApprovedLabel = (opts.labels ?? []).some((l) => l.toLowerCase() === "approved");
  const labelUnverified = hasApprovedLabel && status !== "approved";

  return { status, source, stale, labelUnverified, reviewedAt };
}

type LocalPrLinks = {
  tasks: Map<string, PrLinkedTask[]>;
  reports: Map<string, PrPrivateReport[]>;
  decisions: Map<string, string>;
  task?: (id: string) => PrLinkedTask | undefined;
};

let cachedLinks: { at: number; value: LocalPrLinks } | null = null;

const PR_REF_RE = /\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;
/** The PRs a text names, as a link or as owner/repo#12. */
const extractKeys = (text: string): string[] =>
  [...new Set([...prLinks(text), ...[...text.matchAll(PR_REF_RE)].map((m) => `${m[1].toLowerCase()}#${m[2]}`)])];

type IndexedTask = { stamp: string; item: PrLinkedTask; keys: string[]; reports: PrPrivateReport[] };
/** Task files as last read, by path: there are thousands of finished ones and they hardly change, so each is read once. */
const taskIndex = new Map<string, IndexedTask>();
/** Finished tasks older than this are not searched for PRs; one that a PR itself names (its branch, its ledger) still is found. */
const LINK_DAYS = 21;

function indexTask(path: string, state: string, st = statSync(path)): IndexedTask {
  const stamp = `${st.mtimeMs}:${st.size}`;
  const known = taskIndex.get(path);
  if (known?.stamp === stamp) return known;
  const { meta, body } = readDoc(path);
  const id = meta.id || fileId(path);
  const parsed = parseTaskBody(meta.title ?? id, body);
  const lastRun = parsed.runs.at(-1);
  // Avoid false links when a task's text mentions another PR in passing: what the task was started for and what its runs
  // reported come first, then the title and the last result, and only then the body.
  let keys = taskPrs(meta, lastRun?.summary);
  if (!meta.pr && !meta.prs) {
    const title = String(meta.title ?? ""), repo = String(meta.repo ?? "").trim().toLowerCase();
    let named = extractKeys(title);
    if (!named.length && REPO_RE.test(repo)) named = [...title.matchAll(/(?:^|[\s(])#(\d+)\b/g)].map((m) => `${repo}#${m[1]}`);
    keys = [...new Set([...keys, ...named])];
  }
  if (!keys.length && !meta.prs) keys = extractKeys(body.slice(0, 1800));
  const summary = lastRun?.summary?.trim().slice(0, 400);
  const action = taskPrAction(meta);
  const item: PrLinkedTask = {
    id,
    title: meta.title ?? id,
    state: state === "waiting" && (meta.wake_at || meta.wait_kind) ? "parked" : state === "done" && meta.discussion ? "discussion" : state,
    agent: meta.agent ?? "lead",
    ...(action ? { action } : {}),
    updatedAt: meta.finished ?? meta.started ?? meta.created ?? lastRun?.ts,
    ...(summary ? { summary } : {}),
  };
  // Private internal reports referenced in the task body or run summary
  const reports: PrPrivateReport[] = [];
  const subtitle = `${id} · ${meta.agent ?? "agent"}`;
  if (keys.length) {
    for (const m of body.matchAll(/\b(reports\/[\w./-]+\.m(?:arkdown|d))\b/gi)) reports.push({ path: m[1], name: basename(m[1]), kind: "file", subtitle });
    for (const m of body.matchAll(/(\/media\/[\w.-]+\.m(?:arkdown|d))\b/gi)) reports.push({ path: m[1], name: basename(m[1]), kind: "media", subtitle });
  }
  const entry = { stamp, item, keys, reports };
  taskIndex.set(path, entry);
  return entry;
}

/** A task by its id, wherever it is. */
function linkedTaskById(id: string): PrLinkedTask | undefined {
  for (const state of ["active", "inbox", "waiting", "blocked", "done", "failed"]) {
    const p = P("tasks", state, `${id}.md`);
    try { if (existsSync(p)) return indexTask(p, state).item; } catch { /* moved meanwhile */ }
  }
}

const TASK_RANK: Record<string, number> = { active: 0, inbox: 1, waiting: 2, parked: 2, blocked: 3 };
/** Running and queued ones first, then the newest. */
const byTaskOrder = (a: PrLinkedTask, b: PrLinkedTask) =>
  (TASK_RANK[a.state] ?? 4) - (TASK_RANK[b.state] ?? 4) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
/** Tasks a PR shows. The whole snapshot goes through the cloud in one piece, so the list stays short. */
const TASKS_PER_PR = 10;

/** Scan local tasks (open, and finished in the last LINK_DAYS) & open decisions (cached 15s so switching repos stays instant). */
async function scanLocalPrLinks(): Promise<LocalPrLinks> {
  if (!testModeNoDisk && cachedLinks && Date.now() - cachedLinks.at < 15_000) {
    return cachedLinks.value;
  }
  const tasks = new Map<string, PrLinkedTask[]>();
  const reports = new Map<string, PrPrivateReport[]>();
  const decisions = new Map<string, string>();
  const there = new Set<string>();
  let read = 0;
  const since = Date.now() - LINK_DAYS * 86_400_000;

  for (const state of ["active", "inbox", "waiting", "blocked", "done", "failed"]) {
    for (const p of list(P("tasks", state), /^T-.*\.md$/)) {
      let t: IndexedTask;
      try {
        const st = statSync(p);
        if ((state === "done" || state === "failed") && st.mtimeMs < since) continue;
        // the first scan after a start reads thousands of files: let the daemon breathe in between
        if (!taskIndex.has(p) && ++read % 100 === 0) await Bun.sleep(0);
        t = indexTask(p, state, st);
      } catch { continue; } // moved to another folder since it was listed
      there.add(p);
      for (const k of t.keys) {
        const forPr = tasks.get(k) ?? [];
        if (!forPr.some((x) => x.id === t.item.id)) tasks.set(k, [...forPr, t.item]);
        const docs = reports.get(k) ?? [];
        for (const r of t.reports) if (!docs.some((x) => x.path === r.path)) docs.push(r);
        if (docs.length) reports.set(k, docs);
      }
    }
  }
  for (const p of taskIndex.keys()) if (!there.has(p)) taskIndex.delete(p);
  for (const arr of tasks.values()) arr.sort(byTaskOrder);

  for (const p of list(P("decisions", "open"), /^D-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    for (const k of extractKeys(`${meta.question ?? ""}\n${meta.options ?? ""}\n${body.slice(0, 1500)}`)) {
      if (!decisions.has(k)) decisions.set(k, meta.id);
    }
  }
  const value: LocalPrLinks = { tasks, reports, decisions, task: linkedTaskById };
  if (!testModeNoDisk) cachedLinks = { at: Date.now(), value };
  return value;
}

/** The newest of these cards that the owner answered about this PR with its current commit there. An answer from before the
 *  commit may be what the commit was made for ("only if you change X"), so it accepts nothing about it. */
function ownerAnswerOn(repo: string, number: number, cards: string[], committedAt: unknown): PrItem["ownerAccepted"] {
  const names = new RegExp(`${repo.replace(/[.]/g, "\\.")}(?:/pull/|#)${number}(?!\\d)`, "i");
  return cards.flatMap((id) => {
    const p = P("decisions", "closed", `${id}.md`);
    if (!existsSync(p)) return [];
    const { meta, body } = readDoc(p);
    return /^owner/.test(meta.answered_by ?? "") && meta.ignored !== "yes" && Date.parse(meta.answered) > Date.parse(String(committedAt ?? "")) && names.test(`${meta.question ?? ""}\n${meta.options ?? ""}\n${body}`)
      ? [{ id, at: String(meta.answered ?? "") }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at))[0];
}

export function normalizePrNode(
  node: any,
  opts: {
    ownerGithub: string;
    involvesMe: boolean;
    links: { tasks: Map<string, PrLinkedTask[] | PrLinkedTask>; reports?: Map<string, PrPrivateReport[]>; decisions: Map<string, string>; task?: LocalPrLinks["task"] };
    readLedger?: (repo: string, number: number) => string | null;
    nowMs?: number;
  },
): PrItem | null {
  const repo = String(node?.repository?.nameWithOwner ?? "").toLowerCase();
  const number = Number(node?.number ?? 0);
  if (!repo || !number) return null;
  // Never surface already merged or closed PRs (even if GitHub's search index or cache lagged).
  if (node?.state && String(node.state).toUpperCase() !== "OPEN") return null;

  const id = `${repo}#${number}`;
  const body = String(node.body ?? "").slice(0, 8000);
  const headSha = String(node.headRefOid ?? "");
  const author = String(node.author?.login ?? "unknown");
  const labels = (node.labels?.nodes ?? []).map((l: any) => String(l?.name ?? "")).filter(Boolean);

  const relLedger = `reviews/${repo.replace("/", "__")}#${number}.md`;
  const ledgerRaw = (opts.readLedger ?? readLedgerFile)(repo, number);
  const parsedLedger = parseReviewLedger(ledgerRaw ?? "", headSha);
  // from the whole text: the section can stand below the part that is kept
  const risks = detectBodyRisks(String(node.body ?? ""), parsedLedger.risks, parsedLedger.latestText);

  const resolved = resolveReviewStatus({
    author,
    reviewDecision: node.reviewDecision,
    opinionatedReviews: node.latestOpinionatedReviews?.nodes ?? [],
    labels,
    ledger: parsedLedger.entry,
    unreviewedHead: parsedLedger.unreviewedHead,
    headSha,
  });

  const commitNode = node.commits?.nodes?.[0]?.commit;
  const ownerAccepted = ownerAnswerOn(repo, number, parsedLedger.approvedOn, commitNode?.committedDate);
  const ci = normalizeCi(commitNode?.statusCheckRollup);
  const unresolvedThreads = (node.reviewThreads?.nodes ?? []).filter((t: any) => t && t.isResolved === false).length;

  const allowedMethods: PrMergeMethod[] = [];
  if (node.repository?.squashMergeAllowed !== false) allowedMethods.push("squash");
  if (node.repository?.mergeCommitAllowed !== false) allowedMethods.push("merge");
  if (node.repository?.rebaseMergeAllowed !== false) allowedMethods.push("rebase");
  if (!allowedMethods.length) allowedMethods.push("squash");

  const mergeableRaw = String(node.mergeable ?? "UNKNOWN").toUpperCase();
  const mergeable: PrItem["mergeable"] =
    mergeableRaw === "MERGEABLE" || mergeableRaw === "CONFLICTING" ? mergeableRaw : "UNKNOWN";

  const nowMs = opts.nowMs ?? Date.now();
  // From the verdict: `updatedAt` moves with every comment, so it is only for one without a date.
  const lastTouch = Date.parse(String(resolved.reviewedAt || commitNode?.committedDate || node.updatedAt || node.createdAt || ""));
  const staleRcDays =
    resolved.status === "changes_requested" && Number.isFinite(lastTouch)
      ? Math.max(0, Math.floor((nowMs - lastTouch) / 86_400_000))
      : 0;

  // Linked tasks (active + completed)
  const rawTaskEntry = opts.links.tasks.get(id);
  const named: PrLinkedTask[] = Array.isArray(rawTaskEntry)
    ? rawTaskEntry
    : rawTaskEntry
      ? [rawTaskEntry]
      : [];
  // The task whose branch this is, from the moment the PR opens: agents push as the owner, to `agent/<task>-…`. Anyone
  // else can name a branch the same, so only on the owner's PRs. And the tasks that reviewed it, from the ledger.
  const own = !!opts.ownerGithub && author.toLowerCase() === opts.ownerGithub.toLowerCase();
  const branchTask = own ? String(node.headRefName ?? "").match(/(?:^|[^A-Za-z0-9])(T-[A-Z]?\d{4,})(?![A-Za-z0-9])/)?.[1] : undefined;
  const ownTask = branchTask ? named.find((t) => t.id === branchTask) ?? opts.links.task?.(branchTask) : undefined;
  const reviewers = [...new Set(parsedLedger.rounds.map((r) => r.taskId).filter((t): t is string => !!t))]
    .filter((t) => t !== branchTask && !named.some((x) => x.id === t)).map((t) => opts.links.task?.(t)).filter((t): t is PrLinkedTask => !!t);
  const related = [...named.filter((t) => t !== ownTask), ...reviewers].sort(byTaskOrder);
  // the PR's own task always has a place, however many reviews came after it
  const linkedTasks = (ownTask ? [ownTask, ...related.slice(0, TASKS_PER_PR - 1)] : related.slice(0, TASKS_PER_PR)).sort(byTaskOrder)
    .map((t, i) => (i > 2 && (t.summary?.length ?? 0) > 160 ? { ...t, summary: `${t.summary!.slice(0, 159)}…` } : t));
  const activeTask = linkedTasks.find((t) => ["active", "inbox", "waiting", "parked", "blocked"].includes(t.state));

  // Private internal reports: ledger file + reports referenced in ledger + reports referenced in tasks
  const privateReports: PrPrivateReport[] = [];
  const pushReport = (r: PrPrivateReport) => {
    if (!privateReports.some((x) => x.path === r.path)) privateReports.push(r);
  };
  if (ledgerRaw) {
    pushReport({ path: relLedger, name: `${repo.split("/")[1]}#${number} 内部 Review 台账`, kind: "file", subtitle: relLedger });
  }
  for (const rp of parsedLedger.reportPaths) {
    pushReport({ path: rp, name: basename(rp), kind: rp.startsWith("/media/") ? "media" : "file", subtitle: rp });
  }
  for (const tr of opts.links.reports?.get(id) ?? []) pushReport(tr);

  // Build concise execution story ("经过") combining internal review rounds & task runs
  const story: PrStoryItem[] = [];
  for (const rd of parsedLedger.rounds.slice(0, 4)) {
    const tag = rd.ownerOverride ? "Owner 改判" : rd.verdict === "approve" ? "✅ Approve" : rd.verdict === "changes_requested" ? "❌ Request Changes" : rd.verdict === "decision" ? "💡 待拍板" : "Review";
    story.push({
      at: rd.date,
      kind: rd.ownerOverride ? "override" : "review",
      text: `${tag}${rd.round ? ` (第 ${rd.round} 轮)` : ""}：${rd.summary}`,
      taskId: rd.taskId,
    });
  }
  for (const lt of linkedTasks.slice(0, 4)) {
    if (story.some((s) => s.taskId === lt.id)) continue;
    story.push({
      at: lt.updatedAt ?? "",
      agent: lt.agent,
      kind: "task",
      text: lt.summary ? `${lt.title} — ${lt.summary}` : `${lt.title} (${lt.state})`,
      taskId: lt.id,
    });
  }

  return {
    id,
    repo,
    number,
    url: String(node.url ?? `https://github.com/${repo}/pull/${number}`),
    title: String(node.title ?? ""),
    body: body.slice(0, 16000),
    excerpt: prExcerpt(body),
    author,
    ...(node.author?.avatarUrl ? { authorAvatar: String(node.author.avatarUrl) } : {}),
    isDraft: Boolean(node.isDraft),
    createdAt: String(node.createdAt ?? ""),
    updatedAt: String(node.updatedAt ?? ""),
    baseRef: String(node.baseRefName ?? "main"),
    headRef: String(node.headRefName ?? ""),
    headSha,
    headRepo: node.headRepository?.nameWithOwner ? String(node.headRepository.nameWithOwner).toLowerCase() : undefined,
    maintainerCanModify: typeof node.maintainerCanModify === "boolean" ? node.maintainerCanModify : undefined,
    additions: Number(node.additions ?? 0),
    deletions: Number(node.deletions ?? 0),
    changedFiles: Number(node.changedFiles ?? 0),
    mergeable,
    mergeStateStatus: node.mergeStateStatus ? String(node.mergeStateStatus) : undefined,
    allowedMethods,
    reviewStatus: resolved.status,
    reviewSource: resolved.source,
    reviewStale: resolved.stale,
    ...(resolved.labelUnverified ? { labelUnverified: true } : {}),
    reviewedAt: resolved.reviewedAt,
    staleRcDays,
    risks,
    ledger: parsedLedger.entry,
    ...(ownerAccepted ? { ownerAccepted } : {}),
    ...(parsedLedger.rounds.length ? { ledgerRounds: parsedLedger.rounds } : {}),
    ...(ledgerRaw ? { ledgerPath: relLedger } : {}),
    latestReview: pickLatestReview(node),
    discussions: collectDiscussions(node),
    unresolvedThreads,
    ci,
    activeTask,
    ...(linkedTasks.length ? { linkedTasks } : {}),
    ...(privateReports.length ? { privateReports } : {}),
    ...(story.length ? { story: story.slice(0, 6) } : {}),
    decisionId: opts.links.decisions.get(id),
    involvesMe: opts.involvesMe || (!!opts.ownerGithub && author.toLowerCase() === opts.ownerGithub.toLowerCase()),
  };
}

// ------------------------------------------------------------------ live snapshot cache, local disk persistence & listeners

const RATE_LIMIT_FLOOR = 400;

let snapshot: PrSnapshot = { items: [], repos: [], updatedAt: "", ops: [] };
let lastRefreshMs = 0;
let rateLimitedUntilMs = 0;
let diskLoaded = false;
let testModeNoDisk = false;
let inflightRefresh: Promise<PrSnapshot> | null = null;
const inflightDetails = new Map<string, Promise<PrItem | null>>();
const prListeners = new Set<(snap: PrSnapshot) => void>();

function cacheFilePath(): string {
  return P("prs-cache.json");
}

function loadDiskCacheOnce() {
  if (diskLoaded || testModeNoDisk) return;
  diskLoaded = true;
  try {
    const fp = cacheFilePath();
    if (!existsSync(fp)) return;
    const parsed = JSON.parse(readFileSync(fp, "utf8")) as PrSnapshot;
    if (parsed && Array.isArray(parsed.items)) {
      snapshot = {
        items: parsed.items,
        repos: Array.isArray(parsed.repos) ? parsed.repos : [],
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        ...(parsed.repoUpdatedAt && typeof parsed.repoUpdatedAt === "object" ? { repoUpdatedAt: parsed.repoUpdatedAt } : {}),
        refreshing: false,
        defaultMergeMethod: parsed.defaultMergeMethod,
        ops: [],
        ...(parsed.rateLimit ? { rateLimit: parsed.rateLimit } : {}),
      };
    }
  } catch { /* corrupt local cache starts fresh */ }
}

function saveDiskCache() {
  if (testModeNoDisk) return;
  try {
    const fp = cacheFilePath();
    mkdirSync(join(fp, ".."), { recursive: true });
    const toWrite: PrSnapshot = {
      items: snapshot.items,
      repos: snapshot.repos,
      updatedAt: snapshot.updatedAt,
      ...(snapshot.repoUpdatedAt ? { repoUpdatedAt: snapshot.repoUpdatedAt } : {}),
      defaultMergeMethod: snapshot.defaultMergeMethod,
      ...(snapshot.rateLimit ? { rateLimit: snapshot.rateLimit } : {}),
    };
    writeFileSync(fp, JSON.stringify(toWrite), "utf8");
  } catch { /* best-effort local-first cache */ }
}

export function onPrsChanged(fn: (snap: PrSnapshot) => void): () => void {
  prListeners.add(fn);
  return () => prListeners.delete(fn);
}

function notifyPrListeners(persist = true) {
  if (persist) saveDiskCache();
  for (const fn of prListeners) {
    try { fn(snapshot); } catch {}
  }
}

export function getPrSnapshot(): PrSnapshot {
  loadDiskCacheOnce();
  if (!testModeNoDisk && snapshot.repos.length === 0) {
    const repos = configuredPrRepos(loadConfig());
    if (repos.length) snapshot = { ...snapshot, repos };
  }
  const requested = new Map(mergeEntries().map((e) => [e.id, mergeRequestView(e)]));
  if (!requested.size) return snapshot;
  return { ...snapshot, items: snapshot.items.map((x) => (requested.has(x.id) ? { ...x, merge: requested.get(x.id)! } : x)) };
}

/** Immediately sync cached PR snapshot & Dropdown repo list when `[github]` settings change (e.g. removing/adding a repo). */
export function syncPrReposWithConfig(cfg = loadConfig()): PrSnapshot {
  loadDiskCacheOnce();
  const repos = configuredPrRepos(cfg);
  const allowed = new Set(repos);
  const nextRepoUpdatedAt: Record<string, string> = {};
  for (const [k, v] of Object.entries(snapshot.repoUpdatedAt ?? {})) {
    if (allowed.has(k)) nextRepoUpdatedAt[k] = v;
  }
  snapshot = {
    ...snapshot,
    repos,
    items: snapshot.items.filter((x) => allowed.has(x.repo)),
    repoUpdatedAt: nextRepoUpdatedAt,
    defaultMergeMethod: defaultMergeMethodOf(cfg),
  };
  notifyPrListeners(true);
  return snapshot;
}

export function resetPrCacheForTest() {
  resetMergeQueueForTest();
  testModeNoDisk = true;
  diskLoaded = true;
  snapshot = { items: [], repos: [], updatedAt: "", ops: [] };
  lastRefreshMs = 0;
  rateLimitedUntilMs = 0;
  inflightRefresh = null;
  inflightDetails.clear();
}

function recordOp(op: Omit<PrOp, "at">): PrOp {
  const full: PrOp = { ...op, at: now() };
  const prev = (snapshot.ops ?? []).filter((o) => o.id !== op.id);
  snapshot = { ...snapshot, ops: [full, ...prev].slice(0, MAX_OPS) };
  notifyPrListeners(true);
  return full;
}

export function shouldAutoRefreshPrs(nowMs = Date.now()): boolean {
  if (rateLimitedUntilMs && nowMs < rateLimitedUntilMs) return false;
  return !lastRefreshMs || nowMs - lastRefreshMs >= AUTO_REFRESH_MS;
}

function trackRateLimit(rl: any): { remaining: number; resetAt?: string } | undefined {
  if (!rl || typeof rl.remaining !== "number") return undefined;
  const remaining = Number(rl.remaining);
  const resetAt = typeof rl.resetAt === "string" ? rl.resetAt : undefined;
  if (remaining < RATE_LIMIT_FLOOR) {
    const resetMs = resetAt ? Date.parse(resetAt) : NaN;
    rateLimitedUntilMs = Number.isFinite(resetMs) ? resetMs : Date.now() + 15 * 60_000;
  } else {
    rateLimitedUntilMs = 0;
  }
  return { remaining, resetAt };
}

function applyDetailNode(item: PrItem, detailNode: any): PrItem {
  const fullBody = String(detailNode.body ?? item.body ?? "");
  const body = fullBody.slice(0, 16000);
  const commitNode = detailNode.commits?.nodes?.[0]?.commit;
  const ci = commitNode?.statusCheckRollup ? normalizeCi(commitNode.statusCheckRollup) : item.ci;
  const unresolvedThreads = detailNode.reviewThreads?.nodes
    ? (detailNode.reviewThreads.nodes as any[]).filter((t) => t && t.isResolved === false).length
    : item.unresolvedThreads;
  const latestReview = pickLatestReview(detailNode) ?? item.latestReview;
  const discussions = collectDiscussions(detailNode);
  // from the ledger again: `item.risks` already holds what the listed text said, and not whether the review cleared it
  const ledger = parseReviewLedger(readLedgerFile(item.repo, item.number) ?? "", item.headSha);
  const risks = detectBodyRisks(fullBody, ledger.risks, ledger.latestText);
  const mRaw = String(detailNode.mergeable ?? "").toUpperCase();
  const mergeable: PrItem["mergeable"] = mRaw === "MERGEABLE" || mRaw === "CONFLICTING" ? mRaw : item.mergeable;
  return {
    ...item,
    body,
    excerpt: prExcerpt(body),
    mergeable,
    ci,
    unresolvedThreads,
    latestReview,
    discussions,
    risks,
    detailFetchedAt: now(),
  };
}

const inflightMergeable = new Set<string>();

/** Non-blocking background refresh of GitHub `mergeable` (conflict status) so the fast list never waits 3s on git test-merge. */
function refreshMergeableInBackground(repos: string[]) {
  if (testModeNoDisk || !repos.length) return;
  if (rateLimitedUntilMs && Date.now() < rateLimitedUntilMs) return;
  for (const repo of repos) {
    if (inflightMergeable.has(repo)) continue;
    const [owner, name] = repo.split("/");
    if (!owner || !name) continue;
    inflightMergeable.add(repo);
    const q = `query { rateLimit { remaining resetAt } r0: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number mergeable } } } }`;
    void runGraphql(q)
      .then((res) => {
        if (!res.ok) return;
        const rl = trackRateLimit(res.data?.rateLimit);
        const nodes: any[] = res.data?.r0?.pullRequests?.nodes ?? [];
        const byNum = new Map<number, PrItem["mergeable"]>();
        for (const n of nodes) {
          const m = String(n?.mergeable ?? "").toUpperCase();
          if (m === "MERGEABLE" || m === "CONFLICTING") byNum.set(Number(n.number), m);
        }
        if (!byNum.size) return;
        let changed = false;
        const nextItems = sortPrs(
          snapshot.items.map((x) => {
            if (x.repo !== repo) return x;
            const nextM = byNum.get(x.number);
            if (!nextM || nextM === x.mergeable) return x;
            changed = true;
            return { ...x, mergeable: nextM };
          }),
        );
        if (changed) {
          snapshot = { ...snapshot, items: nextItems, ...(rl ? { rateLimit: rl } : {}) };
          notifyPrListeners(true);
        }
      })
      .catch(() => {})
      .finally(() => { inflightMergeable.delete(repo); });
  }
}

/** On-demand hydration of a single PR's full body, reviews, comments, and CI checks (~1 GraphQL point). */
export async function hydratePrDetail(cfg = loadConfig(), repoInput: string, numberInput: number): Promise<PrItem | null> {
  loadDiskCacheOnce();
  const repo = String(repoInput ?? "").trim().toLowerCase();
  const number = Number(numberInput);
  if (!REPO_RE.test(repo) || !Number.isInteger(number) || number <= 0) return null;
  const prId = `${repo}#${number}`;
  const existing = inflightDetails.get(prId);
  if (existing) return existing;

  const job = (async (): Promise<PrItem | null> => {
    const cur = snapshot.items.find((x) => x.id === prId);
    if (!cur) return null;
    if (rateLimitedUntilMs && Date.now() < rateLimitedUntilMs) return cur;

    const q = buildPrDetailBatchQuery([{ repo, number }]);
    const res = await runGraphql(q);
    if (!res.ok) return cur;
    const rl = trackRateLimit(res.data?.rateLimit);
    const detailNode = res.data?.d0?.pullRequest;
    if (!detailNode) return cur;

    // If the PR was merged or closed since the last list sync, evict it immediately.
    if (detailNode.state && String(detailNode.state).toUpperCase() !== "OPEN") {
      snapshot = {
        ...snapshot,
        items: snapshot.items.filter((x) => x.id !== prId),
        ...(rl ? { rateLimit: rl } : {}),
      };
      notifyPrListeners(true);
      return null;
    }

    const updated = applyDetailNode(cur, detailNode);
    snapshot = {
      ...snapshot,
      items: snapshot.items.map((x) => (x.id === prId ? updated : x)),
      ...(rl ? { rateLimit: rl } : {}),
    };
    notifyPrListeners(true);
    return updated;
  })().finally(() => { inflightDetails.delete(prId); });

  inflightDetails.set(prId, job);
  return job;
}

/** Fetch fresh PR snapshot via 2-tier serial incremental GraphQL (per-repo scoped, deduped, rate-limit aware, local-first cached). */
export async function refreshPrSnapshot(cfg = loadConfig(), opts: { force?: boolean; repo?: string } = {}): Promise<PrSnapshot> {
  loadDiskCacheOnce();
  if (inflightRefresh) return inflightRefresh;
  const repos = configuredPrRepos(cfg);
  const explicitRepo = typeof opts.repo === "string" && REPO_RE.test(opts.repo.trim().toLowerCase()) ? opts.repo.trim().toLowerCase() : "";
  // For non-forced background syncs with multiple repos, rotate 1 repo per tick (oldest synced first) so 8+ repos never burst GitHub rate limits.
  let targetRepo = explicitRepo;
  if (!targetRepo && !opts.force && repos.length > 1) {
    const map = snapshot.repoUpdatedAt ?? {};
    targetRepo = [...repos].sort((a, b) => (map[a] ?? "").localeCompare(map[b] ?? ""))[0];
  }
  if (!opts.force && targetRepo) {
    const prevAt = Date.parse(snapshot.repoUpdatedAt?.[targetRepo] ?? "");
    if (Number.isFinite(prevAt) && Date.now() - prevAt < REFRESH_COOLDOWN_MS) {
      return snapshot;
    }
  }
  if (!opts.force && !targetRepo && lastRefreshMs && Date.now() - lastRefreshMs < REFRESH_COOLDOWN_MS && snapshot.items.length) {
    return snapshot;
  }

  inflightRefresh = (async () => {
    const defaultMergeMethod = defaultMergeMethodOf(cfg);
    if (rateLimitedUntilMs && Date.now() < rateLimitedUntilMs && !opts.force) {
      snapshot = { ...snapshot, repos, defaultMergeMethod, refreshing: false };
      notifyPrListeners(false);
      return snapshot;
    }

    const prevById = new Map(snapshot.items.map((x) => [x.id, x]));
    const queryRepos = targetRepo ? [targetRepo] : repos;
    // Strictly query configured repositories (never pull unrelated repos from global `author:@me` / `review-requested:@me` search when repos are configured)
    const queries = buildPrGraphqlQueries(queryRepos, queryRepos.length === 0);
    const links = await scanLocalPrLinks();
    const ownerGithub = String(cfg.owner?.github ?? "").trim();
    const byId = new Map<string, PrItem>();
    const errors: string[] = [];
    let lastRateLimit = snapshot.rateLimit;

    // Fast Tier 1: single warm HTTP/2 GraphQL index query (~300-600ms, ~1 point/repo).
    // Never blocks on Tier-2 heavy comments/CI hydration — details load on-demand when opening a PR!
    for (const q of queries) {
      const res = await runGraphql(q);
      if (!res.ok) {
        errors.push(res.error);
        continue;
      }
      const data = res.data;
      const rl = trackRateLimit(data.rateLimit);
      if (rl) lastRateLimit = rl;
      for (const [alias, val] of Object.entries<any>(data)) {
        if (alias === "rateLimit") continue;
        const nodes: any[] = val?.pullRequests?.nodes ?? val?.nodes ?? [];
        const personal = alias === "mine" || alias === "reviewRequested";
        for (const n of nodes) {
          const item = normalizePrNode(n, { ownerGithub, involvesMe: personal, links });
          if (!item) continue;
          const prev = prevById.get(item.id);
          const mergeable: PrItem["mergeable"] = item.mergeable !== "UNKNOWN" ? item.mergeable : (prev?.mergeable ?? "UNKNOWN");
          // Carry forward cached Tier-2 discussions & CI checks whenever (updatedAt, headSha) are unchanged!
          const hasInlineDetail = Boolean(n.reviews?.nodes || n.comments?.nodes);
          const merged: PrItem = hasInlineDetail
            ? { ...item, mergeable, detailFetchedAt: now() }
            : prev && prev.detailFetchedAt && prev.updatedAt === item.updatedAt && prev.headSha === item.headSha
              ? {
                  ...item,
                  mergeable,
                  body: item.body || prev.body,
                  excerpt: item.excerpt || prev.excerpt,
                  discussions: prev.discussions,
                  latestReview: prev.latestReview,
                  unresolvedThreads: prev.unresolvedThreads,
                  ci: prev.ci.checks.length ? prev.ci : item.ci,
                  detailFetchedAt: prev.detailFetchedAt,
                }
              : prev
                ? {
                    // Keep stale discussions readable offline until on-demand detail refreshes it
                    ...item,
                    mergeable,
                    body: item.body || prev.body,
                    excerpt: item.excerpt || prev.excerpt,
                    discussions: prev.discussions,
                    latestReview: prev.latestReview,
                    unresolvedThreads: prev.unresolvedThreads,
                  }
                : { ...item, mergeable };
          const cur = byId.get(merged.id);
          if (!cur) byId.set(merged.id, merged);
          else if (personal && !cur.involvesMe) byId.set(merged.id, { ...cur, involvesMe: true });
        }
      }
      if (rateLimitedUntilMs && Date.now() < rateLimitedUntilMs) break;
    }

    // If per-repo refresh, keep only other configured repos' cached items intact
    const allowedRepos = new Set(repos);
    if (targetRepo && !errors.length) {
      for (const prev of snapshot.items) {
        if (prev.repo !== targetRepo && (!allowedRepos.size || allowedRepos.has(prev.repo)) && !byId.has(prev.id)) byId.set(prev.id, prev);
      }
    }

    const items = sortPrs([...byId.values()].filter((x) => !allowedRepos.size || allowedRepos.has(x.repo)));
    const allRepos = repos.length ? repos : [...new Set(items.map((i) => i.repo))];
    const syncedAt = now();
    const nextRepoUpdatedAt: Record<string, string> = { ...(snapshot.repoUpdatedAt ?? {}) };
    if (!errors.length) {
      if (targetRepo) nextRepoUpdatedAt[targetRepo] = syncedAt;
      else for (const r of allRepos) nextRepoUpdatedAt[r] = syncedAt;
    }
    lastRefreshMs = Date.now();
    snapshot = {
      items: items.length || !errors.length ? items : snapshot.items,
      repos: allRepos,
      updatedAt: syncedAt,
      repoUpdatedAt: nextRepoUpdatedAt,
      refreshing: false,
      ...(errors.length ? { error: errors.join("; ") } : {}),
      ...(lastRateLimit ? { rateLimit: lastRateLimit } : {}),
      defaultMergeMethod,
      ops: snapshot.ops ?? [],
    };
    notifyPrListeners(true);
    // Fire-and-forget conflict (`mergeable`) check right after fast list is pushed (0ms blocking on list UI)
    if (!errors.length) refreshMergeableInBackground(queryRepos);
    return snapshot;
  })().finally(() => { inflightRefresh = null; });

  return inflightRefresh;
}

// ------------------------------------------------------------------ Owner explicit merge

export type MergePrInput = {
  repo: string;
  number: number;
  headSha: string;
  method?: PrMergeMethod;
  /** Optional commit subject (e.g. GitHub squash commit title) and extended description. */
  subject?: string;
  body?: string;
  /** Optional updated PR title applied right before merging. */
  title?: string;
  deleteBranch?: boolean;
  opId?: string;
} & PrSeen;

/** What the app showed at the press. Older apps do not send it. */
type PrSeen = { baseRef?: string; ledgerSeen?: string };

/** Withdraw any open pure-merge decision cards that only ask about this PR, so no stale cards stay in chat. */
export function withdrawMergeCardsForPr(repo: string, number: number): string[] {
  const target = `${repo.toLowerCase()}#${number}`;
  const closed: string[] = [];
  for (const p of list(P("decisions", "open"), /^D-.*\.md$/)) {
    const { meta, body } = readDoc(p);
    const prs = mergeCardPrs(meta, body).map((x) => x.toLowerCase());
    if (prs.length === 1 && prs[0] === target) {
      writeDoc(
        P("decisions", "closed", `${meta.id}.md`),
        { ...meta, answer: `merged from PRs (${target})`, answered_by: "owner", answered: now() },
        `${body}\n## Answer (owner)\nMerged ${target} directly from Noop Pull Requests.\n`,
      );
      unlinkSync(p);
      closed.push(meta.id);
    }
  }
  return closed;
}

type MergeResult = { ok: true; message: string; withdrawnCards: string[]; waiting?: boolean } | { ok: false; error: string };

/** What the owner had before them at the press. What comes after it (another base branch, a review) they have not seen. */
function pressOf(id: string, input: PrSeen & { opId?: string }): Pick<MergeEntry, "requestedAt" | "baseRef" | "ledgerSeen" | "oldTitle"> {
  const at = Number(String(input.opId ?? "").match(/:(\d{13})$/)?.[1]); // the press itself: the message can reach this machine much later
  const pr = getPrSnapshot().items.find((x) => x.id === id);
  const baseRef = typeof input.baseRef === "string" && input.baseRef ? input.baseRef : pr?.baseRef;
  return {
    requestedAt: at && at < Date.now() ? new Date(at).toISOString() : now(),
    ...(baseRef ? { baseRef } : {}),
    ledgerSeen: typeof input.ledgerSeen === "string" ? input.ledgerSeen : ledgerRejection(id),
    ...(pr ? { oldTitle: pr.title } : {}),
  };
}

/** `prLedgerRejection` of the ledger file as it is now. The only place such a review shows on the owner's own PRs, where
 *  GitHub refuses a formal one. */
function ledgerRejection(id: string): string {
  const [repo, number] = id.split("#");
  const file = ledgerPath(repo, Number(number));
  return existsSync(file) ? prLedgerRejection(parseReviewLedger(readFileSync(file, "utf8"), "").entry) : "";
}

type LiveReview = { author?: { login?: string } | null; state?: string; submittedAt?: string | null };
/** Someone requested changes after `since` and has not approved since. */
function rejectedAfter(reviews: LiveReview[], since: string): boolean {
  const at = (r: LiveReview) => Date.parse(r.submittedAt ?? "") || 0;
  return reviews.some((r) => r.state === "CHANGES_REQUESTED" && at(r) > Date.parse(since)
    && !reviews.some((o) => o.state === "APPROVED" && o.author?.login === r.author?.login && at(o) > at(r)));
}

/** The owner pressed Merge. The request is kept until the PR is merged; `waiting` means it is not merged yet. */
export async function ownerMergePr(cfg: Cfg, input: MergePrInput): Promise<MergeResult> {
  const repo = String(input.repo ?? "").trim().toLowerCase();
  const number = Number(input.number);
  const headSha = String(input.headSha ?? "").trim();
  if (!REPO_RE.test(repo) || !Number.isInteger(number) || number <= 0 || !/^[0-9a-f]{7,40}$/i.test(headSha)) {
    return { ok: false, error: L("Invalid PR reference or head commit SHA.", "无效的 PR 信息或提交 SHA。") };
  }
  const id = `${repo}#${number}`;
  const opId = input.opId || `merge:${id}:${Date.now()}`;
  putMergeEntry({
    ...pressOf(id, { ...input, opId }),
    id, repo, number, headSha,
    method: MERGE_METHODS.has(input.method as PrMergeMethod) ? (input.method as PrMergeMethod) : defaultMergeMethodOf(cfg),
    ...(typeof input.subject === "string" ? { subject: input.subject.trim().slice(0, 256) } : {}),
    ...(typeof input.body === "string" ? { body: input.body.trim().slice(0, 8000) } : {}),
    ...(typeof input.title === "string" ? { title: input.title.trim().slice(0, 256) } : {}),
    ...(input.deleteBranch ? { deleteBranch: true } : {}),
    state: "merging", note: L("Merging…", "正在合并…"), nextAt: 0, tries: 0, errors: 0, rounds: 0,
  });
  recordOp({ id: opId, prId: id, kind: "merge", state: "running", message: L("Merging…", "正在合并…") });
  const r = await stepMerge(cfg, id);
  recordOp({ id: opId, prId: id, kind: "merge", state: r.ok ? "done" : "error", message: r.ok ? r.message : r.error });
  return r;
}

/** Drops the request; an agent already on the conflicts finishes and pushes, but nothing is merged. */
export function cancelMergeRequest(id: string): boolean {
  if (!dropMergeEntry(id)) return false;
  notifyPrListeners(false);
  return true;
}

// One at a time per repository: every merge moves the base branch, and GitHub refuses a second one that is under way
// ("Base branch was modified"), which is how several quick presses used to fail.
const mergeChains = new Map<string, Promise<unknown>>();
const stepping = new Set<string>(); // requests being tried or in line: the timer leaves them alone
function stepMerge(cfg: Cfg, id: string, hooks: { onNotice?: (text: string) => void } = {}): Promise<MergeResult> {
  const repo = id.split("#")[0];
  stepping.add(id);
  const run = (mergeChains.get(repo) ?? Promise.resolve()).then(() => tryMerge(cfg, id, hooks)).catch((e): MergeResult => {
    console.error(`merge ${id}: ${e}`);
    const entry = mergeEntry(id);
    return entry && entry.state !== "held" ? later(entry, "merging", L("Merge failed, trying again shortly", "合并出错，稍后自动重试")) : { ok: false, error: String(e) };
  }).finally(() => stepping.delete(id));
  mergeChains.set(repo, run);
  return run;
}

/** Keeps the request for another try. The app is told only when what it shows changes. */
function later(entry: MergeEntry, state: MergeEntry["state"], note: string, delayMs = retryDelayMs(entry.tries), patch: Partial<MergeEntry> = {}): MergeResult {
  const cur = mergeEntry(entry.id);
  const message = `${entry.id}: ${note}`;
  // canceled, or pressed again with a newer commit, while this try was running
  if (cur !== entry) return { ok: true, message, withdrawnCards: [], waiting: true };
  const next = { ...entry, tries: entry.tries + 1, ...patch, state, note, nextAt: Date.now() + delayMs };
  putMergeEntry(next);
  const shown = cur.state !== next.state || cur.note !== next.note || cur.taskId !== next.taskId;
  if (shown) notifyPrListeners(false);
  return { ok: true, message, withdrawnCards: [], waiting: true };
}

/** Saves progress on a request; null when it was canceled or pressed again while this try was waiting for an answer. */
function advance(entry: MergeEntry, patch: Partial<MergeEntry>): MergeEntry | null {
  if (mergeEntry(entry.id) !== entry) return null;
  const next = { ...entry, ...patch };
  putMergeEntry(next);
  return next;
}
const superseded = (id: string): MergeResult => ({ ok: true, message: L(`${id} has no merge waiting any more`, `${id} 已没有待处理的合并`), withdrawnCards: [], waiting: true });

/** Stops until the owner presses Merge again. */
function hold(entry: MergeEntry, note: string, hooks: { onNotice?: (text: string) => void }): MergeResult {
  if (mergeEntry(entry.id) === entry) {
    putMergeEntry({ ...entry, state: "held", note, taskId: undefined });
    notifyPrListeners(false);
    hooks.onNotice?.(L(`Not merged: https://github.com/${entry.repo}/pull/${entry.number}\n${note}`, `没有合并：https://github.com/${entry.repo}/pull/${entry.number}\n${note}`));
  }
  return { ok: false, error: note };
}

const MAX_CONFLICT_ROUNDS = 4;
const OPEN_TASK_STATES = ["active", "inbox", "waiting", "blocked"];

/** The agent task working for a merge request, and the commit it hands over for merging. "missing": between two folders
 *  while another machine's change syncs, or gone for good. */
function mergeTask(id: string): { state: "open" | "done" | "canceled" | "failed" | "missing"; head?: string } {
  if (OPEN_TASK_STATES.some((s) => existsSync(P("tasks", s, `${id}.md`)))) return { state: "open" };
  const file = P("tasks", "done", `${id}.md`);
  if (!existsSync(file)) {
    return { state: existsSync(P("tasks", "rejected", `${id}.md`)) ? "canceled" : existsSync(P("tasks", "failed", `${id}.md`)) ? "failed" : "missing" };
  }
  const lastRun = readDoc(file).body.split(/\n## Run /).slice(1).at(-1) ?? ""; // never the task text, which quotes the PR
  return { state: "done", head: lastRun.match(/merge-head:\s*`?([0-9a-f]{40})\b/i)?.[1] };
}

/** Where the commits of a PR are compared: the owner's checkout, else a clone without file contents kept for this only.
 *  null when neither is there; asked again at the next try. */
export async function compareCheckout(repo: string, cfg: Cfg): Promise<string | null> {
  const own = localCheckout(repo, cfg);
  if (existsSync(join(own, ".git"))) return own;
  const dir = join(workspaceRoot(cfg), "pr-compare", repo.replace("/", "-"));
  if (existsSync(join(dir, ".git"))) return dir;
  const half = `${dir}.part`; // a clone cut off by a restart must not pass for a whole one
  rmSync(half, { recursive: true, force: true });
  mkdirSync(join(dir, ".."), { recursive: true });
  const r = await ghExec(["repo", "clone", repo, half, "--", "--quiet", "--no-checkout", "--filter=blob:none"]);
  if (r.code !== 0 || !existsSync(join(half, ".git"))) { console.error(`merge: clone ${repo}: ${r.err.trim().slice(0, 200)}`); return null; }
  renameSync(half, dir);
  return dir;
}

async function tryMerge(cfg: Cfg, id: string, hooks: { onNotice?: (text: string) => void }): Promise<MergeResult> {
  const first = mergeEntry(id);
  if (!first) return superseded(id); // canceled, or an earlier press merged it
  if (first.state === "held") return { ok: false, error: first.note };
  let entry: MergeEntry = first;
  const { repo, number } = entry;

  if (entry.taskId) {
    let ended = "";
    const task = mergeTask(entry.taskId);
    // a failed task may be put back in the queue a moment later (its automatic retry)
    const wait = task.state === "open" || (task.state === "missing" && entry.tries < 30) || (task.state === "failed" && entry.tries < 6);
    if (wait) return later(entry, "resolving", entry.note, 20_000);
    if (task.state === "canceled") ended = L(`${entry.taskId} was canceled.`, `${entry.taskId} 已被取消。`);
    if (task.state === "done" && !task.head) ended = L(`${entry.taskId} ended without a commit to merge. See its result.`, `${entry.taskId} 结束时没有给出可以合并的提交，请看它的结论。`);
    entry = advance(entry, { taskId: undefined, tries: 0, ...(ended ? { ended } : {}), ...(task.head ? { handover: task.head } : {}) })!;
  }

  const refused = (error: string): MergeResult => {
    const why = classifyRefusal(error);
    if (why === "blocked") return later(entry, "waiting", L("Waiting for the checks or reviews GitHub requires", "等待 GitHub 要求的检查或评审"), Math.max(60_000, retryDelayMs(entry.tries)), { errors: 0 });
    if (why === "temporary") return later(entry, "merging", L("GitHub is busy, trying again shortly", "GitHub 暂时没有接受，稍后自动重试"), undefined, { errors: 0 });
    if (entry.errors >= 2) return hold(entry, L(`GitHub refused the merge: ${error.slice(0, 300)}`, `GitHub 拒绝合并：${error.slice(0, 300)}`), hooks);
    return later(entry, "merging", L("Merge failed, trying again shortly", "合并出错，稍后自动重试"), undefined, { errors: entry.errors + 1 });
  };

  // Live preflight check (does NOT block on pending/failing CI per owner's workflow)
  const view = await ghExec(["pr", "view", String(number), "-R", repo, "--json", "state,isDraft,mergeable,headRefOid,title,baseRefName,reviews"]);
  if (view.code !== 0) return refused((view.err || view.out).trim());
  let live: { state: string; isDraft: boolean; mergeable: string; headRefOid: string; title?: string; baseRefName?: string; reviews?: LiveReview[] };
  try { live = JSON.parse(view.out); } catch { return refused("could not parse the PR state: timeout"); }
  if (live.state === "MERGED") return merged(cfg, entry, live, hooks); // by hand, or our own merge whose answer was lost
  if (live.state !== "OPEN") {
    dropMergeEntry(id);
    snapshot = { ...snapshot, items: snapshot.items.filter((x) => x.id !== id) };
    notifyPrListeners(true);
    return { ok: false, error: L(`PR is already ${live.state}.`, `该 PR 当前状态为 ${live.state}，已从列表移除。`) };
  }
  if (entry.ended) return hold(entry, entry.ended, hooks);
  if (live.isDraft) return hold(entry, L("The PR is a draft. Mark it ready for review, then merge again.", "该 PR 是草稿（Draft），请先转为 Ready 再合并。"), hooks);
  const baseRef = live.baseRefName || "main";
  if (!entry.baseRef || entry.oldTitle === undefined) {
    const next = advance(entry, { baseRef: entry.baseRef ?? baseRef, oldTitle: entry.oldTitle ?? live.title ?? "" });
    if (!next) return superseded(id);
    entry = next;
  }
  if (entry.baseRef !== baseRef) {
    return hold(entry, L(`The PR now goes into ${baseRef}, not ${entry.baseRef}. Look at it, then merge again.`, `该 PR 的目标分支从 ${entry.baseRef} 改成了 ${baseRef}，请看过后再点一次合并。`), hooks);
  }
  const ledger = ledgerRejection(id);
  if (rejectedAfter(live.reviews ?? [], entry.requestedAt) || (ledger && ledger !== entry.ledgerSeen)) {
    return hold(entry, L("A review requested changes after you pressed Merge.", "你点合并之后，有评审要求修改。"), hooks);
  }

  // Is this still the PR the owner approved?
  let handResolved = false;
  if (!shaMatches(entry.headSha, live.headRefOid)) {
    const checkout = await compareCheckout(repo, cfg);
    const since = (approved: string) => checkout
      ? headChange((args) => gitExec(checkout, args), number, baseRef, approved, live.headRefOid)
      : Promise.resolve("unknown" as const);
    let change = await since(entry.headSha);
    if (change === "resolved" && entry.handover && (entry.handover === live.headRefOid || (await since(entry.handover)) === "base-only")) change = "base-only";
    // asked again a few times: a fetch can fail, or GitHub can answer with a commit the fetch does not have yet
    const unsure = entry.unsure ?? 0;
    if (change === "unknown" && unsure < 4) return later(entry, "merging", L("Checking the new commits", "正在核对新提交"), undefined, { unsure: unsure + 1 });
    if (change === "unknown") {
      return hold(entry, L("New commits were pushed and Noop could not check what they change. Look at them, then merge again.", "有新提交推送上来，Noop 无法核对它们改了什么，请看过后再点一次合并。"), hooks);
    }
    if (change === "new-work") {
      return hold(entry, L("New commits were pushed after you pressed Merge. Look at them, then merge again.", "你点合并之后又有新的改动推送上来，请看过后再点一次合并。"), hooks);
    }
    handResolved = change === "resolved";
    const next = advance(entry, { unsure: 0, ...(handResolved ? {} : { headSha: live.headRefOid, handover: undefined }) });
    if (!next) return superseded(id);
    entry = next;
  }

  const conflicting = live.mergeable === "CONFLICTING";
  // GitHub still shows the PR as it was before the agent's push
  if (entry.handover && entry.handover !== live.headRefOid && entry.tries < 4) return later(entry, "resolving", entry.note);
  if (conflicting || handResolved) {
    const other = conflicting ? findExistingPrTask(id, "resolve_conflict") : null;
    const note = conflicting ? L("An agent is resolving the conflicts", "Agent 正在解决冲突") : L("An agent is checking how the conflicts were resolved", "Agent 正在核对冲突的解法");
    // someone is on it already, e.g. the daily check of the owner's PRs: look again once they have pushed
    if (other && findExistingPrTask(id, "resolve_conflict_and_merge", true) !== other) return later(entry, "resolving", note, 180_000);
    if (entry.rounds >= MAX_CONFLICT_ROUNDS) {
      return hold(entry, L(`Agents could not get this PR ready in ${MAX_CONFLICT_ROUNDS} tries. See the PR's tasks.`, `Agent 试了 ${MAX_CONFLICT_ROUNDS} 次仍没能处理好冲突，请看该 PR 的任务记录。`), hooks);
    }
    const task = await dispatchPrTask(cfg, {
      repo, number, action: "resolve_conflict_and_merge",
      note: handResolved ? `The owner approved commit ${entry.headSha}. The head is now ${live.headRefOid}: since then only merges of the base branch were pushed, and in at least one of them the result was edited by hand. Read \`git show --remerge-diff\` of each of those merges before anything else. If one holds more than a conflict resolution, do not hand over a merge-head: say what it holds in your summary.`
        : `The owner approved commit ${live.headRefOid}. If the PR's head is another commit when you start, and more than merges of the base branch came on top, stop: hand over no merge-head and say what was pushed.`,
    });
    if (!task.ok) return refused(task.error);
    return later(entry, "resolving", note, 20_000, { taskId: task.taskId, rounds: entry.rounds + 1, tries: 0 });
  }

  const subject = entry.subject ?? "";
  const updatedTitle = entry.title || (subject ? subject.replace(new RegExp(`\\s*\\(#${number}\\)\\s*$`), "").trim() : "");
  if (updatedTitle && updatedTitle !== (live.title ?? "").trim() && live.title === entry.oldTitle) {
    const patch = await ghExec(["api", "-X", "PATCH", `repos/${repo}/pulls/${number}`, "-f", `title=${updatedTitle}`]);
    if (patch.code !== 0) return refused(`Failed to update PR title before merge: ${(patch.err || patch.out).trim()}`);
    live.title = updatedTitle;
  }

  const args = ["pr", "merge", String(number), "-R", repo, `--${entry.method}`, "--match-head-commit", live.headRefOid];
  if (entry.method !== "rebase") {
    if (subject) args.push("--subject", subject);
    if (entry.body !== undefined) args.push("--body", entry.body);
  }
  if (entry.deleteBranch) args.push("--delete-branch");
  if (mergeEntry(id) !== entry) return superseded(id);
  const done = await ghExec(args);
  if (done.code !== 0) return refused((done.err || done.out || "gh pr merge failed").trim());
  return merged(cfg, entry, live, hooks);
}

async function merged(cfg: Cfg, entry: MergeEntry, live: { headRefOid: string; title?: string }, hooks: { onNotice?: (text: string) => void }): Promise<MergeResult> {
  const { id, repo, number, method } = entry;
  // Remove immediately from snapshot & push `$prs` before git commit/push so clients update right away
  dropMergeEntry(id);
  snapshot = { ...snapshot, items: snapshot.items.filter((x) => x.id !== id) };
  notifyPrListeners(true);
  const message = L(`Merged ${id} (${method})`, `已合并 ${id}（${method}）`);
  const withdrawnCards = await locked(async () => {
    const cards = withdrawMergeCardsForPr(repo, number);
    journal(hostName(cfg), `🔀 merged ${id} (--${method}, ${live.headRefOid.slice(0, 9)})`);
    if (cards.length) await _commitPush(`withdraw merged PR cards ${cards.join(",")}`).catch(() => {});
    return cards;
  });
  return { ok: true, message, withdrawnCards };
}

/** Takes up every merge request whose time has come. Costs nothing while there are none. */
export async function runMergeQueue(cfg: Cfg, hooks: { onNotice?: (text: string) => void } = {}, at = Date.now()): Promise<void> {
  const due = mergeEntries().filter((e) => e.state !== "held" && e.nextAt <= at && !stepping.has(e.id) && !(e.taskId && mergeTask(e.taskId).state === "open"));
  await Promise.all(due.map((e) => stepMerge(cfg, e.id, hooks)));
}

/** Primary only. Requests saved before a restart go on from here. */
export function startMergeQueue(hooks: { onNotice?: (text: string) => void }) {
  setInterval(() => {
    if (mergeEntries().length) void runMergeQueue(loadConfig(), hooks).catch((e) => console.error(`merge queue: ${e}`));
  }, 5_000);
}

// ------------------------------------------------------------------ Owner review state override

export type OverridePrInput = {
  repo: string;
  number: number;
  status: "approved" | "changes_requested";
  reason?: string;
  dispatchFix?: boolean;
  opId?: string;
};

/** Longer than anyone types into the field: what the owner writes reaches the agent whole. */
const MAX_REASON = 4000;

type OverrideResult = { ok: true; message: string; taskId?: string } | { ok: false; error: string };
const overriding = new Map<string, { asked: string; run: Promise<OverrideResult> }>();

/** The owner's own review of a PR. One at a time for a PR: the same press again (a second device, a double click) posts no
 *  second review and asks no second agent. */
export function ownerOverridePr(cfg: Cfg, input: OverridePrInput): Promise<OverrideResult> {
  const prId = `${String(input.repo ?? "").trim().toLowerCase()}#${Number(input.number)}`;
  const asked = JSON.stringify([input.status, String(input.reason ?? "").trim(), input.dispatchFix === true]);
  const before = overriding.get(prId);
  if (before?.asked === asked) {
    return before.run.then((r) => {
      if (input.opId) recordOp({ id: input.opId, prId, kind: "override", state: r.ok ? "done" : "error", message: r.ok ? r.message : r.error });
      return r;
    });
  }
  const run = (before?.run ?? Promise.resolve()).then(() => {}, () => {}).then(() => overridePr(cfg, input));
  const entry = { asked, run };
  overriding.set(prId, entry);
  const over = () => { if (overriding.get(prId) === entry) overriding.delete(prId); };
  run.then(over, over);
  return run;
}

async function overridePr(cfg: Cfg, input: OverridePrInput): Promise<OverrideResult> {
  const repo = String(input.repo ?? "").trim().toLowerCase();
  const number = Number(input.number);
  const targetStatus = input.status;
  const reason = String(input.reason ?? "").trim().slice(0, MAX_REASON);
  if (!REPO_RE.test(repo) || !Number.isInteger(number) || number <= 0 || (targetStatus !== "approved" && targetStatus !== "changes_requested")) {
    return { ok: false, error: L("Invalid override request.", "无效的状态改判参数。") };
  }
  const prId = `${repo}#${number}`;
  const opId = input.opId || `override:${prId}:${Date.now()}`;
  recordOp({ id: opId, prId, kind: "override", state: "running", message: L("Updating review state…", "正在更新评审状态…") });

  const view = await ghExec(["pr", "view", String(number), "-R", repo, "--json", "headRefOid,author,title,url,baseRefName,headRefName"]);
  if (view.code !== 0) {
    const error = `gh pr view ${prId} failed: ${(view.err || view.out).trim()}`;
    recordOp({ id: opId, prId, kind: "override", state: "error", message: error });
    return { ok: false, error };
  }
  const live = JSON.parse(view.out) as { headRefOid: string; author?: { login?: string }; title?: string; url?: string; baseRefName?: string; headRefName?: string };
  const ownerGh = String(cfg.owner?.github ?? "").trim().toLowerCase();
  const isOwnPr = !!ownerGh && String(live.author?.login ?? "").toLowerCase() === ownerGh;

  // The owner's words are for the team, never for GitHub: the PR says what was decided, and an agent writes the author why.
  const explained = targetStatus === "changes_requested" && !!reason;
  const said = targetStatus === "approved" ? "Approved by owner." : `Changes requested by owner.${explained ? " The details follow in a comment." : ""}`;

  // 1. Real GitHub review (when not own PR — GitHub forbids self-approve / self-request-changes; also gracefully fall back if owner.github is unset)
  const postOwnComment = async () => {
    const prefix = targetStatus === "approved" ? "✅" : "❌";
    await ghExec(["pr", "comment", String(number), "-R", repo, "--body", `${prefix} ${said}`]);
  };
  if (!isOwnPr) {
    const reviewArgs = ["pr", "review", String(number), "-R", repo, targetStatus === "approved" ? "--approve" : "--request-changes"];
    reviewArgs.push("--body", said);
    const rr = await ghExec(reviewArgs);
    if (rr.code !== 0) {
      const error = (rr.err || rr.out || "gh pr review failed").trim();
      if (/own pull request|pull request author|cannot (approve|request changes)/i.test(error)) {
        await postOwnComment();
      } else {
        recordOp({ id: opId, prId, kind: "override", state: "error", message: error });
        return { ok: false, error };
      }
    }
  } else {
    await postOwnComment();
  }

  // 2. Write authoritative owner override to local ledger & update cached snapshot immediately after GitHub confirms
  //    (before slow label sync / git-lock commit-push / optional fix dispatch, so clients & subsequent refreshes agree 100%)
  const day = now().slice(0, 10);
  const shortSha = live.headRefOid.slice(0, 10);
  const verdictLine = targetStatus === "approved" ? "✅ Approved" : "❌ Request Changes";
  const entryText = `\n## ${day} · owner override · head ${shortSha} · ${verdictLine}\n- ${reason || (targetStatus === "approved" ? "Approved by owner from Noop." : "Owner flipped status to Request Changes from Noop.")}\n`;
  try {
    const fp = ledgerPath(repo, number);
    mkdirSync(P("reviews"), { recursive: true });
    if (!existsSync(fp)) writeFileSync(fp, `# ${prId}\n`);
    appendFileSync(fp, entryText);
  } catch {
    /* ignore local write error; retried in locked commit */
  }
  const accepted = snapshot.items.find((x) => x.id === prId && x.headSha === live.headRefOid)?.ownerAccepted;
  snapshot = {
    ...snapshot,
    items: sortPrs(snapshot.items.map((x) => {
      if (x.id !== prId) return x;
      return {
        ...x,
        ownerAccepted: undefined,
        reviewStatus: targetStatus,
        reviewSource: "owner",
        reviewStale: false,
        labelUnverified: false,
        reviewedAt: day,
        staleRcDays: 0,
        ledger: {
          date: day,
          headSha: shortSha,
          verdict: targetStatus === "approved" ? "approve" : "changes_requested",
          summary: reason.slice(0, 500) || (targetStatus === "approved" ? "Owner override: Approved" : "Owner override: Request Changes"),
          ownerOverride: true,
          matchesHead: true,
        },
      };
    })),
  };

  if (targetStatus === "changes_requested") dropMergeEntry(prId); // the owner changed their mind about merging
  const message = targetStatus === "approved"
    ? L(`Marked ${prId} as Approved`, `已将 ${prId} 改为 Approved`)
    : L(`Marked ${prId} as Request Changes`, `已将 ${prId} 改为 Request Changes`);
  recordOp({ id: opId, prId, kind: "override", state: "done", message });

  // 3. Best-effort label sync (never blocks or fails the confirmed review state)
  const addLabel = targetStatus === "approved" ? "Approved" : "Request Changes";
  const removeLabel = targetStatus === "approved" ? "Request Changes" : "Approved";
  await ghExec(["pr", "edit", String(number), "-R", repo, "--add-label", addLabel, "--remove-label", removeLabel]).catch(() => {});

  // 4. Commit & push the ledger update in data repo
  await locked(async () => {
    journal(hostName(cfg), `🏷️ owner override ${prId} -> ${targetStatus}${reason ? `: ${reason.slice(0, 80)}` : targetStatus === "changes_requested" ? " (no reason written)" : ""}`);
    await _commitPush(`owner override ${prId}`).catch(() => {});
  });

  // whoever is on the changes the owner asked for before stops
  if (targetStatus === "approved") {
    for (const asked of ["fix_review", "write_review"] as const) {
      const id = findExistingPrTask(prId, asked, true);
      if (id) await talkToTask(id, L(`${prId} is approved now. Stop here: no more commits, comments or reviews on it.`, `${prId} 已改为通过，到此为止：不再推送提交、评论或重新审查。`));
    }
  }

  let taskId: string | undefined;
  if (targetStatus === "changes_requested" && (input.dispatchFix || explained)) {
    const act = await dispatchPrAction(cfg, {
      repo,
      number,
      action: input.dispatchFix ? "fix_review" : "write_review",
      note: reason ? `Owner requested changes on ${prId}: ${reason}` : noReasonNote(accepted),
    });
    if (act.ok) taskId = act.taskId;
  }

  return { ok: true, message, taskId };
}

/** What an agent is told when the owner gave no reason; it must not take a guess for the owner's wish. */
const noReasonNote = (accepted: PrItem["ownerAccepted"]) => `**No reason was written.**${accepted ? ` The owner accepted this same commit on ${accepted.id}, so the press may be a mistake.` : ""}

- Points that are already written down and still open (the ledger, a review or a comment on the PR) are what to work on; the summary says that you took them from there.
- With no such point, change nothing and post nothing on the PR. Ask the owner via \`needs_decision\` what to change, in one short card: say that no reason was written, and give "a mistake, restore the approval" as an option${accepted ? ", first" : ""}.`;

export type EditPrTitleInput = {
  repo: string;
  number: number;
  title: string;
  opId?: string;
};

/** Update a PR's title directly on GitHub and patch the cached snapshot in place. */
export async function ownerEditPrTitle(
  _cfg: Cfg,
  input: EditPrTitleInput,
): Promise<{ ok: true; title: string; message: string } | { ok: false; error: string }> {
  const repo = String(input.repo ?? "").trim().toLowerCase();
  const number = Number(input.number);
  const title = String(input.title ?? "").trim().slice(0, 256);
  if (!REPO_RE.test(repo) || !Number.isInteger(number) || number <= 0 || !title) {
    return { ok: false, error: L("PR reference and non-empty title required.", "请填写有效的 PR 标题。") };
  }
  const prId = `${repo}#${number}`;
  const opId = input.opId || `title:${prId}:${Date.now()}`;
  const r = await ghExec(["api", "-X", "PATCH", `repos/${repo}/pulls/${number}`, "-f", `title=${title}`]);
  if (r.code !== 0) {
    const error = `Failed to update title for ${prId}: ${(r.err || r.out).trim()}`;
    recordOp({ id: opId, prId, kind: "action", state: "error", message: error });
    return { ok: false, error };
  }
  getPrSnapshot(); // loads the cache; what it returns also carries merge requests, which are not stored here
  const cur = snapshot;
  snapshot = {
    ...cur,
    updatedAt: now(),
    items: cur.items.map((x) => (x.id === prId ? { ...x, title } : x)),
  };
  const message = L(`Updated title for ${prId}`, `已更新 ${prId} 标题`);
  recordOp({ id: opId, prId, kind: "action", state: "done", message });
  return { ok: true, title, message };
}

// ------------------------------------------------------------------ Zero-token conflict preflight & agent dispatch

export type ConflictPreflight = {
  checked: boolean;
  clean: boolean;
  conflictFiles: string[];
  commitSummary: string;
};

/** Zero-token git merge-tree preflight on the local checkout (touches no working tree, costs 0 LLM tokens). */
export async function preflightConflicts(cfg: Cfg, repo: string, number: number, baseRef: string, headSha: string): Promise<ConflictPreflight> {
  const checkout = localCheckout(repo, cfg);
  if (!existsSync(join(checkout, ".git"))) return { checked: false, clean: false, conflictFiles: [], commitSummary: "" };

  await gitExec(checkout, ["fetch", "--quiet", "origin", baseRef, `pull/${number}/head`]);
  const head = headSha || (await gitExec(checkout, ["rev-parse", "FETCH_HEAD"])).out.trim();
  const base = `origin/${baseRef}`;

  const mt = await gitExec(checkout, ["merge-tree", "--write-tree", "--name-only", "--no-messages", base, head]);
  const log = await gitExec(checkout, ["log", "--left-right", "--oneline", "--max-count=12", `${base}...${head}`]);
  const commitSummary = log.code === 0 ? log.out.trim() : "";

  if (mt.code === 0) return { checked: true, clean: true, conflictFiles: [], commitSummary };
  // git merge-tree exits 1 on conflicts: line 1 is tree OID, subsequent non-empty lines are conflicting paths
  const files = mt.out.split("\n").slice(1).map((l) => l.trim()).filter((l) => l && !/^[0-9a-f]{40}$/i.test(l));
  return { checked: true, clean: false, conflictFiles: [...new Set(files)], commitSummary };
}

/** What a task was asked to do for its PR; undefined when only its own words can tell. */
function taskPrAction(meta: Record<string, any>): PrActionKind | undefined {
  const asked = String(meta.pr_action ?? "");
  return asked && asked !== "custom" ? asked as PrActionKind : undefined;
}

/** Find an existing open task already handling this PR for the same kind of action (prevents duplicate token spend). */
function findExistingPrTask(prId: string, action: PrActionKind, exact = false): string | null {
  const target = prId.toLowerCase();
  const [repo, num] = target.split("#");
  const url = `github.com/${repo}/pull/${num}`;
  for (const state of ["active", "inbox", "waiting", "blocked"]) {
    for (const p of list(P("tasks", state), /^T-.*\.md$/)) {
      const { meta, body } = readDoc(p);
      const hay = `${meta.title ?? ""}\n${body.slice(0, 1200)}`.toLowerCase();
      const mentions = (ref: string) => hay.split(ref).slice(1).some((rest) => !/^\d/.test(rest)); // #74 is not #744
      if (meta.pr ? String(meta.pr).toLowerCase() !== target : !mentions(target) && !mentions(url)) continue;
      const does = taskPrAction(meta);
      if (action === "custom") { if (meta.pr_action === "custom") return meta.id; continue; }
      // the title of a task asked for from a PR has the PR's own title in it, which says nothing about the work
      if (exact || does ? does === action || (!exact && coversPrAction(does, action))
        : action === "resolve_conflict" ? /conflict|冲突/i.test(meta.title ?? "") : action === "review" && /review|审查/i.test(meta.title ?? "")) return meta.id;
    }
  }
  return null;
}

function pickAgentForAction(action: PrActionKind, repo: string): string {
  const has = (name: string) => existsSync(P("agents", name));
  if ((action === "review" || action === "write_review") && has("reviewer")) return "reviewer";
  if ((action === "resolve_conflict" || action === "resolve_conflict_and_merge" || action === "fix_ci" || action === "followup_stale" || action === "fix_review") &&
    /nsh|gpui|nex|omamail|cargo|quickjs/i.test(repo) && has("rust-maintainer")) return "rust-maintainer";
  return has("lead") ? "lead" : "lead";
}

export type DispatchPrActionInput = {
  repo: string;
  number: number;
  action: PrActionKind;
  note?: string;
  opId?: string;
  /** The commit the owner had before them. Older apps do not send it. */
  headSha?: string;
} & PrSeen;

/** What the owner chose on a PR. "Resolve & merge" is a press of Merge too: the queue merges what the agent hands over. */
export async function dispatchPrAction(cfg: Cfg, input: DispatchPrActionInput): ReturnType<typeof dispatchPrTask> {
  const id = `${String(input.repo ?? "").trim().toLowerCase()}#${Number(input.number)}`;
  if (input.action !== "resolve_conflict_and_merge") return dispatchPrTask(cfg, input);
  await dispatching.get(id)?.catch(() => {}); // an agent may just be being put on the conflicts
  const pr = getPrSnapshot().items.find((x) => x.id === id);
  const seen = /^[0-9a-f]{40}$/i.test(String(input.headSha ?? "")) ? String(input.headSha) : pr?.headSha;
  if (!seen) return { ok: false, error: L("Refresh the pull requests first.", "请先刷新 PR 列表。") };
  const note = [`The owner approved commit ${seen}. If the PR's head is another commit when you start, and more than merges of the base branch came on top, stop: hand over no merge-head and say what was pushed.`, input.note].filter(Boolean).join("\n\n");
  const press = pressOf(id, input);
  // an agent is on the conflicts already: a second one would do the work twice, so the queue waits for the first one's push,
  // and has an agent check it where conflicts were resolved by hand, as after a press of Merge
  const other = findExistingPrTask(id, "resolve_conflict_and_merge", true) ? null : findExistingPrTask(id, "resolve_conflict");
  const r: Awaited<ReturnType<typeof dispatchPrTask>> = other
    ? { ok: true, taskId: other, reused: true, message: L(`${other} is on the conflicts; the merge follows once they are resolved and checked`, `${other} 正在解决冲突，解决并核对后自动合并`) }
    : await dispatchPrTask(cfg, { ...input, note });
  if (other && r.ok) recordOp({ id: input.opId || `action:${input.action}:${id}:${Date.now()}`, prId: id, kind: "action", state: "done", message: r.message, taskId: other });
  if (r.ok) {
    const [repo] = id.split("#"), before = mergeEntry(id), usual = defaultMergeMethodOf(cfg);
    putMergeEntry({
      ...press,
      method: !pr?.allowedMethods?.length || pr.allowedMethods.includes(usual) ? usual : pr.allowedMethods[0],
      ...(before ? { method: before.method, subject: before.subject, body: before.body, title: before.title, oldTitle: before.oldTitle, deleteBranch: before.deleteBranch } : {}),
      id, repo, number: Number(input.number), headSha: seen, state: "resolving",
      note: L("An agent is resolving the conflicts", "Agent 正在解决冲突"), nextAt: 0, tries: 0, errors: 0, ...(other ? { rounds: 0 } : { rounds: 1, taskId: r.taskId }),
    });
    notifyPrListeners(false);
  }
  return r;
}

/** The owner's own words to an agent about a PR: they go to the one that is on it, and only it reads them. */
const inOwnerWords = (action: PrActionKind) => action === "custom" || action === "fix_review" || action === "write_review";
/** How a Request Changes reaches the PR's author. */
const TELL_AUTHOR = `Tell the author what has to change, in one signed comment on the PR (skip what a comment there already covers). The owner's words are a private note to you: never quote, translate or paraphrase them line by line, and do not mention the owner's chat, Noop or internal notes. Check each point against the diff, then write it as a reviewer would: what is wrong, where (\`file:line\`), why, and what would settle it, politely and in English unless the PR's discussion is in another language. The same goes for whatever the owner adds to this task later. If the owner has approved the PR meanwhile, stop.`;

type DispatchResult = { ok: true; taskId: string; reused?: boolean; message: string } | { ok: false; error: string };

/** Adds the owner's words to a task. False when it does not take them: one that waits on a card would take them for the
 *  answer to a question the owner has not seen. The daemon's own way also wakes the machine that has the task. */
let talkToTask = async (id: string, text: string): Promise<boolean> => {
  const state = ["inbox", "active", "waiting"].find((s) => existsSync(P("tasks", s, `${id}.md`)));
  if (state) (await import("./brain")).addFollowUp(P("tasks", state, `${id}.md`), text, state === "waiting");
  return !!state;
};
export function setPrTaskTalk(fn: typeof talkToTask) { talkToTask = fn; }

export type PrTalk = { id: string; url: string; repo: string; number: number; title: string; note: string; existing: string | null };
/** Takes what the owner wrote about a PR into its discussion; resolves with the task that holds it, before the answer. */
let discussPr: ((pr: PrTalk) => Promise<string>) | null = null;
export function setPrDiscuss(fn: typeof discussPr) { discussPr = fn; }

/** The PR shows its discussion at once: the task files are read again only with the next refresh. */
function linkDiscussion(prId: string, taskId: string) {
  snapshot = { ...snapshot, items: snapshot.items.map((x) => x.id !== prId || x.linkedTasks?.some((t) => t.id === taskId) ? x
    : { ...x, linkedTasks: [{ id: taskId, title: L("Discussion", "讨论"), state: "discussion", agent: "lead", updatedAt: now() }, ...(x.linkedTasks ?? [])] }) };
  notifyPrListeners(true);
}

const diffs = new Map<string, string>(); // by PR and head: a discussion asks for the same one again and again
/** A PR as a discussion needs it: its facts, the review ledger and its diff, cut to size. */
export async function prForDiscussion(pr: string, maxDiff = 70_000): Promise<string> {
  const id = pr.toLowerCase(), [repo, num] = id.split("#");
  if (!REPO_RE.test(repo ?? "") || !/^\d+$/.test(num ?? "")) return "";
  const x = snapshot.items.find((i) => i.id === id);
  const key = `${id}@${x?.headSha ?? ""}`;
  let diff = x?.headSha ? diffs.get(key) : undefined;
  const [view, fresh] = await Promise.all([
    ghExec(["pr", "view", num, "-R", repo, "--json", "title,body,state,isDraft,author,headRefName,baseRefName,mergeable,reviewDecision,additions,deletions,files,comments,reviews,statusCheckRollup"]).catch(() => null),
    diff === undefined ? ghExec(["pr", "diff", num, "-R", repo]).catch(() => null) : null,
  ]);
  if (fresh?.code === 0) {
    diff = fresh.out;
    if (diffs.size > 20) diffs.clear();
    if (x?.headSha) diffs.set(key, diff);
  }
  let facts = "";
  try {
    const v = JSON.parse(view?.code === 0 ? view.out : "");
    const checks = (v.statusCheckRollup ?? []).map((c: any) => `${c.name ?? c.context}: ${c.conclusion || c.state || c.status}`);
    const said = [...(v.reviews ?? []).map((r: any) => ({ at: r.submittedAt, who: r.author?.login, text: `[${r.state}] ${r.body}` })), ...(v.comments ?? []).map((c: any) => ({ at: c.createdAt, who: c.author?.login, text: c.body }))]
      .sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-15).map((c) => `- ${c.at} ${c.who}: ${String(c.text).slice(0, 1200)}`);
    facts = [`${id} ${v.title}\nState: ${v.state}${v.isDraft ? " (draft)" : ""} · ${v.headRefName} → ${v.baseRefName} · by ${v.author?.login} · mergeable ${v.mergeable} · review ${v.reviewDecision || "none"} · +${v.additions} −${v.deletions}`,
      `Files: ${(v.files ?? []).slice(0, 80).map((f: any) => `${f.path} (+${f.additions} −${f.deletions})`).join(", ")}`,
      checks.length && `Checks: ${checks.slice(0, 40).join("; ")}`, v.body && `Description:\n${String(v.body).slice(0, 5000)}`, said.length && `Reviews and comments:\n${said.join("\n")}`].filter(Boolean).join("\n\n");
  } catch { facts = x ? `${id} ${x.title}\n${x.headRef} → ${x.baseRef}\n(GitHub did not answer: this may be out of date)` : `${id} (GitHub did not answer)`; }
  const ledger = readLedgerFile(repo, Number(num));
  return [facts, ledger && `Our own review notes:\n${ledger.slice(0, 8000)}`,
    diff === undefined ? "The diff could not be read." : `Diff${diff.length > maxDiff ? ` (the first ${maxDiff} of ${diff.length} characters; say so when the answer may be in the rest)` : ""}:\n${diff.slice(0, maxDiff)}`].filter(Boolean).join("\n\n");
}

const dispatching = new Map<string, Promise<unknown>>();
/** One at a time for a PR: a task is found by its file, which the press before this one may not have written yet. */
function dispatchPrTask(cfg: Cfg, input: DispatchPrActionInput): Promise<DispatchResult> {
  if (input.action === "cancel_merge") return dispatchPrTaskNow(cfg, input);
  const id = `${String(input.repo ?? "").trim().toLowerCase()}#${Number(input.number)}`;
  const run = (dispatching.get(id) ?? Promise.resolve()).then(() => {}, () => {}).then(() => dispatchPrTaskNow(cfg, input));
  dispatching.set(id, run);
  const over = () => { if (dispatching.get(id) === run) dispatching.delete(id); };
  run.then(over, over);
  return run;
}

async function dispatchPrTaskNow(cfg: Cfg, input: DispatchPrActionInput): Promise<DispatchResult> {
  const repo = String(input.repo ?? "").trim().toLowerCase();
  const number = Number(input.number);
  const action = input.action;
  const note = String(input.note ?? "").trim().slice(0, MAX_REASON + 200);
  if (!REPO_RE.test(repo) || !Number.isInteger(number) || number <= 0) {
    return { ok: false, error: L("Invalid PR reference.", "无效的 PR 信息。") };
  }
  const prId = `${repo}#${number}`;
  const prUrl = `https://github.com/${repo}/pull/${number}`;
  const opId = input.opId || `action:${action}:${prId}:${Date.now()}`;

  if (action === "cancel_merge") {
    const had = cancelMergeRequest(prId);
    const message = had ? L(`Merge of ${prId} canceled`, `已取消合并 ${prId}`) : L(`${prId} has no merge request`, `${prId} 没有待处理的合并`);
    recordOp({ id: opId, prId, kind: "action", state: "done", message });
    return { ok: true, taskId: "", message };
  }

  // Token-saving dedupe: reuse an existing active/queued task for the same PR & action
  if (!inOwnerWords(action)) {
    // only a task that hands over a commit can end in a merge, not any task about this PR's conflicts
    const existing = findExistingPrTask(prId, action, action === "resolve_conflict_and_merge");
    if (existing) {
      const message = L(`Already tracked by ${existing}`, `已在任务 ${existing} 中处理`);
      recordOp({ id: opId, prId, kind: "action", state: "done", message, taskId: existing });
      return { ok: true, taskId: existing, reused: true, message };
    }
  }

  // the owner writes in the PR's conversation: it is talked over there; an order starts the work from that same task
  if (action === "custom" && note && discussPr) {
    const taskId = await discussPr({ id: prId, url: prUrl, repo, number, title: snapshot.items.find((x) => x.id === prId)?.title ?? "", note, existing: findExistingPrTask(prId, action) });
    cachedLinks = null;
    linkDiscussion(prId, taskId);
    recordOp({ id: opId, prId, kind: "action", state: "done", message: L(`In ${taskId}`, `在 ${taskId} 里讨论`), taskId });
    return { ok: true, taskId, message: L(`In ${taskId}`, `在 ${taskId} 里讨论`) };
  }

  // the owner's own words go to the agent that is on it: a second one would work on the same branch
  if (inOwnerWords(action) && note) {
    const existing = findExistingPrTask(prId, action);
    if (existing && await talkToTask(existing, note)) {
      cachedLinks = null;
      const message = L(`Passed on to ${existing}`, `已转告 ${existing}`);
      recordOp({ id: opId, prId, kind: "action", state: "done", message, taskId: existing });
      return { ok: true, taskId: existing, reused: true, message };
    }
  }

  recordOp({ id: opId, prId, kind: "action", state: "running", message: L("Dispatching agent…", "正在派发 Agent…") });

  const cached = snapshot.items.find((x) => x.id === prId);
  const baseRef = cached?.baseRef ?? "main";
  const headRef = cached?.headRef ?? "";
  const headSha = cached?.headSha ?? "";
  const headRepo = cached?.headRepo ?? repo;
  const titleSuffix = cached?.title ? ` (${cached.title.slice(0, 60)})` : "";
  const agent = pickAgentForAction(action, repo);

  let title = "";
  let body = "";
  const extra: Record<string, string> = { origin: "owner", pr: prId, pr_action: action };
  if (headSha) extra.pr_head = headSha.slice(0, 12);

  if (action === "resolve_conflict" || action === "resolve_conflict_and_merge") {
    const pre = await preflightConflicts(cfg, repo, number, baseRef, headSha);
    const autoMerge = action === "resolve_conflict_and_merge";
    title = autoMerge
      ? L(`Resolve conflicts & merge ${prId}${titleSuffix}`, `解决冲突并合并 ${prId}${titleSuffix}`)
      : L(`Resolve conflicts on ${prId}${titleSuffix}`, `解决 ${prId} 代码冲突${titleSuffix}`);
    const preflightSection = pre.checked
      ? pre.conflictFiles.length
        ? `\n## Zero-token git preflight (exact conflicting files)\n${pre.conflictFiles.map((f) => `- ${f}`).join("\n")}\n${pre.commitSummary ? `\nRecent commits on both sides:\n\`\`\`\n${pre.commitSummary}\n\`\`\`\n` : ""}`
        : `\n## Zero-token git preflight\n\`git merge-tree\` against \`origin/${baseRef}\` merged cleanly with no textual conflict markers; verify the build/tests and push the merge commit.\n`
      : "";
    body = `Owner requested conflict resolution for ${prUrl} (${prId}).
Head branch: \`${headRef || "(check via gh pr view)"}\` (repo: \`${headRepo}\`, base: \`${baseRef}\`, head SHA: \`${headSha.slice(0, 12) || "latest"}\`).
${preflightSection}
## Rules (token-efficient & hold-until-merged, T-16383)
1. Work in this task's detached worktree; fetch \`origin/${baseRef}\` and the PR branch (\`git fetch origin pull/${number}/head\`).
2. Run \`git merge origin/${baseRef}\` (NEVER rebase or force-push).
3. Resolve only the conflicting hunks while preserving both the PR's intent and \`${baseRef}\`'s newer changes; regenerate lockfiles/snapshots if needed.
4. Run targeted build + tests for the affected crates/modules, then push normally to \`${headRepo}\` branch \`${headRef || "<head>"}\` and leave one short signed comment listing the resolved files.
5. ${autoMerge
  ? `The owner has asked to merge ${prId}; Noop merges it as soon as you hand over the commit. DO NOT merge it yourself and do not wait for CI. Put adjustments the merge needs into the merge commit itself (amend it before pushing): any other commit stops the merge. Return \`done\` with \`merge-head: <full 40-character SHA you pushed>\` at the end of the summary's first line (if the branch needed no change, its current head). Leave it out if the PR should not be merged, and say why. If \`${baseRef}\` moves on meanwhile, Noop deals with it.`
  : `After pushing, DO NOT finish yet: return \`waiting\` with \`wait_kind: "event"\`, \`wait_reason: "person"\` and a zero-token \`wait_check\` (\`gh pr view ${number} -R ${repo} --json state,mergeable\`) so this task automatically re-merges \`${baseRef}\` if another conflict appears before merge, and exits cleanly once the PR is MERGED or CLOSED.`}
6. If a conflict requires a product or public API decision, stop and ask via \`needs_decision\`.${note ? `\n\n## Owner note\n${note}` : ""}`;
  } else if (action === "followup_stale") {
    const ledgerNote = cached?.ledger?.summary ? `\n## Latest review ledger (${cached.ledger.date})\n${cached.ledger.summary}\n` : "";
    title = L(`Follow up stale RC ${prId}${titleSuffix}`, `跟进滞留 RC ${prId}${titleSuffix}`);
    body = `Owner requested priority follow-up on stale Request Changes PR ${prUrl} (${prId}, ${cached?.staleRcDays ?? STALE_RC_DAYS}+ days since last update).
${ledgerNote}
## Goal (per reviewer profile & pr-hygiene)
1. Inspect the PR diff, discussion, and \`reviews/${repo.replace("/", "__")}#${number}.md\` against latest \`${baseRef}\`.
2. Decide whether the PR is still feasible and needed:
   - **If obsolete, already superseded on \`${baseRef}\`, or unfeasible**: DO NOT close unilaterally — send a concise \`needs_decision\` recommending Close with a 1-sentence reason.
   - **If feasible**: check \`maintainerCanModify\` and read outside code per security policy first; push small, clean fixes/tests/conflict merges directly to the PR branch (no new/changed public API without owner sign-off), leave one signed English comment summarizing the changes, and move the PR to \`✅ Approve\`.
3. If the owner adds what they want changed: ${TELL_AUTHOR}${note ? `\n\n## Owner note\n${note}` : ""}`;
  } else if (action === "fix_review") {
    const writer = findExistingPrTask(prId, "write_review", true);
    const ledgerFile = `reviews/${repo.replace("/", "__")}#${number}.md`;
    title = L(`Make the requested changes on ${prId}${titleSuffix}`, `按意见修改 ${prId}${titleSuffix}`);
    body = `The owner set ${prUrl} (${prId}, head \`${headSha.slice(0, 12) || "latest"}\`) to Request Changes and wants it fixed.

## What the owner asked for
${note || "See the latest review."}

1. Read the PR diff, its discussion and \`${ledgerFile}\` against the latest \`${baseRef}\`. Read outside code per the security policy before running it.
2. ${TELL_AUTHOR}${writer ? ` ${writer} is already writing to the author about what the owner asked for before: leave that to it.` : ""} Say that a fix is on its way if you can push one.
3. Fix every point on the PR branch (merge \`origin/${baseRef}\`, never rebase or force-push; no new or changed public API without the owner's sign-off), verify locally with before/after evidence, push, and leave one short signed English comment on what changed.
4. If the branch does not take pushes (\`maintainerCanModify\`), or a point needs a decision, say so and stop via \`needs_decision\`.
5. Once pushed, have the PR reviewed again (a follow-up for the \`reviewer\` agent when there is one) per \`policies/review.md\`, so the review state and labels match the new head. Never merge it. Return \`done\` then; do not wait for CI or the merge.`;
  } else if (action === "write_review") {
    title = L(`Tell the author what to change on ${prId}${titleSuffix}`, `把修改意见写给 ${prId} 的作者${titleSuffix}`);
    body = `The owner set ${prUrl} (${prId}, head \`${headSha.slice(0, 12) || "latest"}\`) to Request Changes. GitHub shows the state without a reason so far.

## What the owner asked for
${note}

1. Read the PR diff, its discussion and \`reviews/${repo.replace("/", "__")}#${number}.md\`.
2. ${TELL_AUTHOR}
3. Leave the PR's code, review state and labels as they are; the author makes the changes. If the owner's words cannot be turned into a concrete request, ask via \`needs_decision\` instead of guessing.`;
  } else if (action === "review") {
    title = L(`Review ${prId}${titleSuffix}`, `审查 ${prId}${titleSuffix}`);
    body = `Owner requested a thorough review of ${prUrl} (${prId}, head \`${headSha.slice(0, 12) || "latest"}\`).
Follow your reviewer profile and \`policies/review.md\`:
- Check public API changes (API design standard) and zero performance regression first.
- Verify build/tests in a fresh worktree and update \`reviews/${repo.replace("/", "__")}#${number}.md\` (write the internal ledger summary in ${L("English", "Simplified Chinese")}, the owner's language; keep public GitHub comments in English).
- Submit a real GitHub verdict (\`--approve\` / \`--request-changes\`, or signed \`✅\`/\`❌\` comment on owner's own PR).${note ? `\n\n## Owner note\n${note}` : ""}`;
  } else if (action === "fix_ci") {
    const failedChecks = (cached?.ci.checks ?? []).filter((c) => c.status === "failed").map((c) => `- ${c.name}${c.url ? ` (${c.url})` : ""}`).join("\n");
    title = L(`Fix CI on ${prId}${titleSuffix}`, `修复 ${prId} 红 CI${titleSuffix}`);
    body = `Owner requested fixing failing CI on ${prUrl} (${prId}, head \`${headSha.slice(0, 12) || "latest"}\`).
${failedChecks ? `## Failing checks\n${failedChecks}\n` : ""}
1. Check whether \`${baseRef}\` has the same failure first (\`gh run list -R ${repo} -b ${baseRef} -L 5\`).
2. Inspect failed logs with \`gh run view <run-id> -R ${repo} --log-failed\`.
3. Fix on the PR branch in a fresh worktree (merge \`origin/${baseRef}\` if drift; never force-push), verify locally, push, and leave a short signed comment.${note ? `\n\n## Owner note\n${note}` : ""}`;
  } else {
    title = L(`Handle ${prId}: ${note.slice(0, 50) || "owner instruction"}`, `处理 ${prId}：${note.slice(0, 50) || "按指令跟进"}`);
    body = `Owner instruction for ${prUrl} (${prId}, head \`${headSha.slice(0, 12) || "latest"}\`):\n\n${note || "Check this PR and take the appropriate next step."}`;
  }

  const taskId = await locked(async () => {
    const id = newTask(title, body, { agent, repo, priority: "high", source: "owner", extra });
    journal(hostName(cfg), `🤖 PR action ${action} on ${prId} → ${id}`);
    await _commitPush(`pr action ${action} ${prId} ${id}`).catch(() => {});
    return id;
  });

  // Immediately link activeTask in cached snapshot; the links read from disk a moment ago do not have it yet
  cachedLinks = null;
  snapshot = {
    ...snapshot,
    items: snapshot.items.map((x) =>
      x.id === prId ? { ...x, activeTask: { id: taskId, title, state: "inbox", agent, action } } : x,
    ),
  };

  const message = L(`Dispatched ${taskId}`, `已派发任务 ${taskId}`);
  recordOp({ id: opId, prId, kind: "action", state: "done", message, taskId });
  return { ok: true, taskId, message };
}

/** Validate settings patch for `[github]` (`repos` & `default_merge_method`). */
export function githubSettingsPatch(v: unknown): Record<string, unknown> {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (Array.isArray(o.repos)) {
    out.repos = [...new Set(o.repos.map((r) => String(r).trim().toLowerCase()).filter((r) => REPO_RE.test(r)))].slice(0, 40);
  }
  if (typeof o.default_merge_method === "string" && MERGE_METHODS.has(o.default_merge_method.toLowerCase() as PrMergeMethod)) {
    out.default_merge_method = o.default_merge_method.toLowerCase();
  }
  return out;
}
