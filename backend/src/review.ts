// `noop pr review <PR url> <form.json>`: one command posts a review, writes its ledger entry and sets the label.
//
// The reviewer fills in a form instead of free text, so code can compare it with the pull request: free text left the bad news
// out or worded it so that no rule could find it. `reviewProblems` lists every reason an approval would be refused. For now
// that list is only recorded (`- check:` in the ledger) and printed; it stops nothing, and no gate or permission depends on it.
//
// Approving is the owner's right to give: without `[review] approve = true` a ✅ goes out as a comment.
//
// What stops a post is a broken form: unreadable JSON, a field of the wrong type, or a text that opens with another verdict
// than the form's.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Cfg, P, ROOT, hostName, now, readDoc, signature } from "./core";
import { parsePrRef } from "./merge";
import { type GhRunner, NO_API_RE, defaultGh, ledgerPath, runBounded } from "./prs";
import { shellBash } from "./shell";

export type Measure = { unit?: string; main?: number; pr?: number; noise_pct?: number };
export type Scene = Measure & { scene?: string; memory?: Measure; raw?: string };
export type ReviewForm = {
  /** The full SHA that was reviewed. */
  head: string;
  verdict: "approve" | "request_changes" | "comment";
  round?: number;
  /** The public text: a file next to the form. Opens with ✅, ❌ or 💡; the signature is added when it is missing. */
  body: string;
  /** Which case does not work today without this change. */
  needed?: string;
  /** Only for repos with `[review.security]`. `no_reviewer`: why no security reviewer was asked, team members' S2 only. */
  security?: { tier?: string; read?: string; result?: string; no_reviewer?: string };
  /** Lower is better in every measure. `accepted`: the owner's card that takes the slowdown of this PR. */
  perf?: { hot?: boolean; why?: string; scenes?: Scene[]; accepted?: string };
  /** New names other crates or apps can see, and public behavior that changes. */
  names?: { name?: string; decision?: string }[];
  ui?: false | { before?: string; after?: string };
  /** Private ledger lines. */
  notes?: string[];
  /** Why a problem the check lists is wrong here: counted as a false alarm when the trial is settled. */
  disagree?: string;
};

export type Problem = { code: string; text: string };
/** An answered decision card. A card the owner skipped is `byOwner: false`. Code cannot tell a yes from a no, so the ledger shows
 *  the answer next to what it is used for. */
export type Card = { byOwner: boolean; answer: string; text: string };
/** What the code knows by itself, whatever the form says. */
export type ReviewFacts = {
  repo: string;
  number: number;
  author: string;
  head: string;
  body: string;
  /** Tier from the repo's security tool; "unknown" when it could not run. Absent: the repo has none. */
  tier?: string;
  inTeam?: boolean;
  /** The security reviewer cleared this head (its ledger entry). */
  cleared?: boolean;
  /** Direction and API of this author's pull requests are the author's own call. */
  ownCall?: boolean;
  card: (id: string) => Card | null;
  /** The raw file exists in the hub, has content, and so can be read again later. */
  kept: (path: string) => boolean;
};

const said = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const LEVEL: Record<string, number> = { S0: 0, S1: 1, S2: 2, unknown: 2 };
/** Above this share, a slowdown inside the noise is not equal, it is unknown. */
const COARSE_PCT = 10;

/** Slowdown in percent. From zero, anything is a loss. */
const loss = (m: Measure) => (m.main! > 0 ? ((m.pr! - m.main!) / m.main!) * 100 : m.pr! > 0 ? Infinity : 0);
const measured = (m?: Measure) => !!m && num(m.main) && num(m.pr) && num(m.noise_pct) && said(m.unit);
const slower = (m?: Measure) => measured(m) && loss(m!) > m!.noise_pct!;
const tooCoarse = (m?: Measure) => measured(m) && !slower(m) && loss(m!) > COARSE_PCT;
const show = (m: Measure) => `${m.main} -> ${m.pr} ${m.unit}`;

const UNIT = "(?:ns|[µμu]s|ms|s|[KMG]i?B|instructions)";
/** The PR text has a table of times or memory before and after the change. */
export function measuresPerf(body: string): boolean {
  let header = "";
  for (const line of body.replace(/\r/g, "").split("\n").map((l) => l.trim())) {
    if (!line.startsWith("|")) { header = ""; continue; }
    if (!header) { header = line; continue; }
    // the unit stands in the cells, or once in the header: "Before (ms)"
    const cell = new RegExp(`\\(${UNIT}\\)`).test(header) ? /\d/ : new RegExp(`\\d\\s*${UNIT}(?![\\w])`);
    if (/\b(?:before|main|baseline)\b/i.test(header) && line.split("|").filter((c) => cell.test(c)).length >= 2) return true;
  }
  return false;
}

/** Text of the `## Public API` section of a PR description, "" without one. */
export function apiSectionOf(body: string): string {
  const text = body.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/^```[\s\S]*?^```/gm, (code) => code.replace(/^#/gm, " #"));
  return text.match(/^#{1,3}\s*Public API[^\n]*\n([\s\S]*?)(?=^#{1,3}\s|$(?![\s\S]))/im)?.[1]?.trim() ?? "";
}
/** The section opens with "None" or the like, and names nothing hidden after it: "None for apps. `x` is new and hidden from the docs". */
export function changesNothing(section: string): boolean {
  const first = section.split("\n")[0].replace(/^[-*_`\s]+/, "").trim();
  return !/doc\(hidden\)|hidden from the docs/i.test(section)
    && (NO_API_RE.test(first) || /^(?:none\b(?!\s+of)|n\/a|not applicable|unchanged|no(?:\s+(?:new\s+(?:public\s+)?names?|changes?))?\W*$|无|没有)/i.test(first));
}

/** Every reason this approval would be refused; empty = none. Pure, so it is tested without GitHub. */
export function reviewProblems(form: ReviewForm, f: ReviewFacts): Problem[] {
  const out: Problem[] = [];
  const add = (code: string, text: string) => void out.push({ code, text });
  if (form.head !== f.head) add("head", `reviewed ${form.head.slice(0, 9)}, the pull request is at ${f.head.slice(0, 9)}`);
  if (form.verdict !== "approve") return out; // the rest says what an approval needs

  if (!said(form.needed)) add("need", "`needed` does not say which case fails today without the change");

  if (f.tier) {
    const s = form.security ?? {};
    const claimed = LEVEL[s.tier ?? ""];
    if (claimed === undefined || !said(s.read) || !said(s.result)) add("security", "`security` needs tier, read and result");
    if (claimed !== undefined && claimed < LEVEL[f.tier]) add("security", `the form says ${s.tier}, the tool ${f.tier === "unknown" ? "could not run, which counts as S2" : `says ${f.tier}`}`);
    if (Math.max(LEVEL[f.tier], claimed ?? 0) === 2 && !f.cleared && !(f.inTeam && said(s.no_reviewer)))
      add("security-review", `S2 without a security reviewer's verdict for this head${f.inTeam ? ", and `security.no_reviewer` gives no reason" : ""}`);
  }

  const card = (id: string | undefined): Card | null => (said(id) ? f.card(id.trim()) : null);
  const perf = form.perf ?? {};
  if (perf.hot === true) {
    const scenes = Array.isArray(perf.scenes) ? perf.scenes : [];
    if (!scenes.length) add("perf-missing", "a hot path without one measured scene");
    const lost: string[] = [];
    scenes.forEach((s, i) => {
      const name = said(s.scene) ? s.scene : `scene ${i + 1}`;
      const missing = [
        !said(s.scene) && "its name", !measured(s) && "main, pr, noise_pct and unit", !measured(s.memory) && "memory (main, pr, noise_pct, unit)",
        [s, s.memory].some((m) => /^(?:fps|hz)$|\/\s*s$/i.test(m?.unit ?? "")) && "a unit where lower is better",
        (tooCoarse(s) || tooCoarse(s.memory)) && `a finer measurement: more than ${COARSE_PCT}% slower, and the noise is larger still`,
        !(said(s.raw) && f.kept(s.raw)) && "a raw file kept in the hub",
      ].filter(Boolean);
      if (missing.length) add("perf-missing", `${name}: ${missing.join("; ")}`);
      if (slower(s)) lost.push(`${name} ${show(s)}, noise ${s.noise_pct}%`);
      if (slower(s.memory)) lost.push(`${name} memory ${show(s.memory!)}, noise ${s.memory!.noise_pct}%`);
    });
    if (lost.length) {
      const c = card(perf.accepted);
      // a cost is taken for one pull request, so the card has to name it
      const taken = c?.byOwner && new RegExp(`${f.repo}(?:/pull/|#)${f.number}(?!\\d)`, "i").test(c.text);
      if (!taken) {
        const why = !said(perf.accepted) ? "" : !c ? ` (${perf.accepted} is no answered card)` : !c.byOwner ? ` (the owner did not decide ${perf.accepted})` : ` (${perf.accepted} does not name this pull request)`;
        for (const l of lost) add("perf-slower", `slower than main: ${l}${why}`);
      }
    }
  } else if (perf.hot !== false || !said(perf.why)) add("perf-missing", "`perf` needs hot: true with scenes, or hot: false with why");
  else if (measuresPerf(f.body)) add("perf-body", "`perf.hot` is false, but the pull request itself measures time or memory against main");

  const section = apiSectionOf(f.body);
  const names = Array.isArray(form.names) ? form.names : [];
  if (!Array.isArray(form.names)) add("api-missing", "`names` is missing; [] when nothing public is new or behaves differently");
  else if (!names.length && section && !changesNothing(section))
    add("api-body", "`names` is empty, but the Public API section of the pull request lists a change");
  names.forEach((n, i) => {
    if (!said(n.name)) return add("api-missing", `name ${i + 1} is empty`);
    // "reactive::park(h: H) -> bool" → "park"
    const last = n.name.replace(/(?<=\w)[(<][\s\S]*$/, "").match(/[\w-]+(?=\W*$)/)?.[0];
    if (!last || !new RegExp(`(?<![\\w-])${last}(?![\\w-])`).test(section)) add("api-body", `${n.name} is not in the Public API section of the pull request`);
    if (f.ownCall) return;
    const c = card(n.decision);
    if (!c?.byOwner) add("api-card", `${n.name}: ${!said(n.decision) ? "no decision card" : c ? `the owner did not decide ${n.decision}` : `${n.decision} is no answered card`}`);
  });

  if (form.ui === undefined) add("ui", "`ui` is missing; false when nothing visible changes");
  else if (form.ui) for (const side of ["before", "after"] as const) {
    const image = form.ui[side];
    if (!said(image) || !(/^(?:https?:\/)?\/\S/.test(image) && !/^\/(?!media\/)/.test(image) || f.kept(image))) add("ui", `a visible change without the image ${side} it (a link, /media/…, or a file in the hub)`);
  }
  return out;
}

const MARK: Record<ReviewForm["verdict"], string> = { approve: "✅", request_changes: "❌", comment: "💡" };

type Shape = "text" | "number" | "flag" | Shape[] | { [key: string]: Shape };
const SCENE: Shape = { scene: "text", unit: "text", main: "number", pr: "number", noise_pct: "number", memory: { unit: "text", main: "number", pr: "number", noise_pct: "number" }, raw: "text" };
const FORM: { [key: string]: Shape } = {
  head: "text", verdict: "text", round: "number", body: "text", needed: "text", disagree: "text", notes: ["text"],
  security: { tier: "text", read: "text", result: "text", no_reviewer: "text" },
  perf: { hot: "flag", why: "text", accepted: "text", scenes: [SCENE] },
  names: [{ name: "text", decision: "text" }], ui: { before: "text", after: "text" },
};
/** The first field that is of another type than the form has, or that it does not have at all (a typo would read as missing). */
export function wrongType(v: unknown, shape: Shape, at = ""): string {
  if (typeof shape === "string") return typeof v === { text: "string", number: "number", flag: "boolean" }[shape] ? "" : `\`${at}\` must be ${shape === "flag" ? "true or false" : shape === "text" ? "a text" : "a number"}`;
  if (Array.isArray(shape)) return Array.isArray(v) ? v.map((x, i) => wrongType(x, shape[0], `${at}[${i}]`)).find(Boolean) ?? "" : `\`${at}\` must be a list`;
  if (!v || typeof v !== "object" || Array.isArray(v)) return `\`${at || "the form"}\` must be an object`;
  for (const [k, x] of Object.entries(v)) {
    const name = at ? `${at}.${k}` : k;
    if (!Object.hasOwn(shape, k)) return `unknown field \`${name}\``;
    const bad = name === "ui" && x === false ? "" : wrongType(x, shape[k], name);
    if (bad) return bad;
  }
  return "";
}

/** Reads the form and its text. Throws when they cannot be posted as they are. */
export function readForm(file: string): { form: ReviewForm; text: string } {
  let form: ReviewForm;
  try { form = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(`cannot read the form ${file}: ${(e as Error).message}`); }
  const bad = wrongType(form, FORM);
  if (bad) throw new Error(`the form ${file}: ${bad}`);
  if (!Object.hasOwn(MARK, form.verdict ?? "")) throw new Error("`verdict` must be approve, request_changes or comment");
  if (!/^[0-9a-f]{40}$/.test(form.head ?? "")) throw new Error("`head` must be the full SHA you reviewed");
  if (!said(form.body)) throw new Error("`body` must name the file with the public text");
  const text = readFileSync(resolve(dirname(file), form.body), "utf8").trim();
  if (!text.startsWith(MARK[form.verdict])) throw new Error(`the text must open with ${MARK[form.verdict]} (verdict ${form.verdict}); it opens with "${text.slice(0, 20)}"`);
  return { form, text };
}

const line = (s: string) => s.replace(/\s+/g, " ").trim();

/** The ledger entry, in the shape `parseReviewLedger` reads. */
export function ledgerEntry(form: ReviewForm, problems: Problem[], o: { task: string; agent: string; how: string; url: string; date: string; card?: ReviewFacts["card"] }): string {
  const perf = form.perf ?? {};
  const names = (form.names ?? []).filter((n) => said(n.name));
  const s = form.security;
  const decided = (id?: string) => (said(id) ? `${id}${o.card?.(id) ? `: ${line(o.card(id)!.answer).slice(0, 60)}` : ""}` : "no card");
  const lines = [
    ...(form.notes ?? []).map(line),
    names.length ? `Public API: ${names.map((n) => `${line(n.name!)} (${decided(n.decision)})`).join(", ")}`
      : problems.some((p) => p.code === "api-body") ? "Public API: named in the description, not in the form" : form.names && "api: none",
    said(form.needed) && `needed: ${line(form.needed)}`,
    perf.hot === false && said(perf.why) && `perf: not a hot path, ${line(perf.why)}`,
    ...(perf.hot ? perf.scenes ?? [] : []).map((x) => {
      const m = x.memory;
      return `perf: ${line(x.scene ?? "?")}: ${measured(x) ? `${show(x)} (noise ${x.noise_pct}%)` : "not measured"}, memory ${measured(m) ? `${show(m!)} (noise ${m!.noise_pct}%)` : "not measured"}${slower(x) || slower(m) ? " · slower" : ""} · ${x.raw ?? "no raw file"}`;
    }),
    said(perf.accepted) && `perf accepted: ${decided(perf.accepted)}`,
    form.ui && `images: ${form.ui.before ?? "none"} | ${form.ui.after ?? "none"}`,
    s && `security: ${s.tier ?? "?"} · ${line(s.read ?? "")} · ${line(s.result ?? "")}${said(s.no_reviewer) ? ` · no security reviewer: ${line(s.no_reviewer)}` : ""}`,
    `review: ${o.url}`,
    problems.length ? `check: would refuse · ${problems.map((p) => `${p.code}: ${line(p.text)}`).join(" · ")}` : "check: pass",
    said(form.disagree) && problems.length && `check disputed: ${line(form.disagree)}`,
  ].filter(said);
  return `\n## ${o.date} · ${o.task} (${o.agent}) · head ${form.head.slice(0, 10)} · ${MARK[form.verdict]} ${o.how}${form.round ? ` · round ${form.round}` : ""}\n${lines.map((l) => `- ${l}`).join("\n")}\n`;
}

/** The last verdict of `role` in the ledger for this head lets it through. An entry that waits for one does not count. */
export function clearedBy(ledger: string, head: string, role: string): boolean {
  const last = ledger.split(/^##\s+/m).slice(1).map((s) => s.split("\n")[0]).findLast((title) => {
    const sha = title.match(/\bhead\s+([0-9a-f]{7,40})\b/)?.[1];
    return !!sha && head.startsWith(sha) && new RegExp(`(?:[（(]|·\\s*)${role}\\b`, "i").test(title);
  });
  return !!last && !/❌|💡|not cleared/i.test(last);
}

function answeredCard(id: string): Card | null {
  const file = /^D-[A-Z]?\d+$/.test(id) ? P("decisions", "closed", `${id}.md`) : "";
  if (!file || !existsSync(file)) return null;
  const { meta, body } = readDoc(file);
  return { byOwner: /^owner\b/.test(meta.answered_by ?? "") && meta.ignored !== "yes", answer: meta.answer ?? "", text: `${meta.question ?? ""}\n${body}` };
}

function kept(path: string): boolean {
  const full = isAbsolute(path) ? path : P(path);
  const rel = relative(ROOT, full);
  try { return !rel.startsWith("..") && !isAbsolute(rel) && statSync(full).isFile() && statSync(full).size > 0; } catch { return false; }
}

const list = (v: unknown): string[] => [v ?? []].flat().map((x) => String(x).trim().toLowerCase()).filter(Boolean);

type Deps = { gh?: GhRunner; run?: typeof runBounded };

export async function prReviewCmd(cfg: Cfg, ref: string, formFile: string, o: { repo?: string; task?: string; dryRun?: boolean }, deps: Deps = {}): Promise<string> {
  const gh = deps.gh ?? defaultGh, run = deps.run ?? runBounded;
  const target = parsePrRef(ref, o.repo);
  if (!target) throw new Error("usage: noop pr review <PR url | owner/repo#N> <form.json> --task <T-id> [--dry-run]");
  const { repo, number } = target, label = `${repo}#${number}`;
  const task = o.task?.trim() ?? "";
  if (!/^T-[A-Z]?\d+$/.test(task)) throw new Error("--task <T-id> is needed: the ledger names the task of a review");
  const { form, text } = readForm(formFile);

  const view = await gh(["pr", "view", String(number), "-R", repo, "--json", "headRefOid,author,body"]);
  if (view.code !== 0) throw new Error(`gh pr view ${label} failed: ${(view.err || view.out).trim()}`);
  const pr = JSON.parse(view.out) as { headRefOid: string; author?: { login?: string }; body?: string };
  const author = (pr.author?.login ?? "").toLowerCase();
  const agent = process.env.NOOP_AGENT || "reviewer";

  const file = ledgerPath(repo, number);
  const ledger = existsSync(file) ? readFileSync(file, "utf8") : "";
  const sec = Object.entries(cfg.review?.security ?? {}).find(([r]) => r.toLowerCase() === repo)?.[1] as { tool?: string; reviewer?: string; team?: string } | undefined;
  const facts: ReviewFacts = {
    repo, number, author, head: pr.headRefOid, body: pr.body ?? "", card: answeredCard, kept,
    ownCall: list(cfg.review?.comment_only).includes(author),
  };
  if (sec?.tool) {
    try {
      const r = await run(["python3", P(sec.tool), String(number), "--json"], 5 * 60_000);
      const got = JSON.parse(r.out) as { tier: string; head: string };
      facts.tier = got.tier in LEVEL && got.head === pr.headRefOid ? got.tier : "unknown";
    } catch { facts.tier = "unknown"; }
    const team = sec.team && existsSync(P(sec.team)) ? readFileSync(P(sec.team), "utf8") : "";
    facts.inTeam = [...team.matchAll(/^\|\s*([\w-]+)\s*\|/gm)].some((m) => m[1].toLowerCase() === author);
    facts.cleared = !!sec.reviewer && (agent === sec.reviewer || clearedBy(ledger, pr.headRefOid, sec.reviewer));
  }

  const problems = reviewProblems(form, facts);
  const found = problems.length
    ? `check: would refuse (recorded only, nothing is stopped)\n${problems.map((p) => `- ${p.code}: ${p.text}`).join("\n")}`
    : "check: pass";
  if (o.dryRun) return `${found}\nnothing posted (--dry-run)`;

  const last = ledger.split(/^##\s+/m).slice(1).at(-1) ?? "";
  const already = (last.includes(` ${task} (${agent}) · head ${form.head.slice(0, 10)} · ${MARK[form.verdict]}`) || "") && last.match(/^- review: (\S+)/m)?.[1];
  if (already) throw new Error(`${task} already posted this verdict for this head: ${already}`);

  // GitHub refuses a formal review on one's own pull request, and some authors decide on theirs: those get a comment
  const own = author === String(cfg.owner?.github ?? "").trim().replace(/^@/, "").toLowerCase();
  const formal = !own && (form.verdict === "approve" ? cfg.review?.approve === true : (form.verdict === "request_changes" && !facts.ownCall));
  const full = /^🤖 \[Noop\]\(/m.test(text) ? text : `${text}\n\n${signature(agent, hostName(cfg), cfg, process.env.NOOP_MODEL)}`;
  // pinned to the reviewed commit: a push during the review is not approved with it
  const posted = formal
    ? await gh(["api", `repos/${repo}/pulls/${number}/reviews`, "-f", `commit_id=${form.head}`, "-f", `event=${form.verdict === "approve" ? "APPROVE" : "REQUEST_CHANGES"}`, "-f", `body=${full}`, "--jq", ".html_url"])
    : await gh(["pr", "comment", String(number), "-R", repo, "--body", full]);
  if (posted.code === 124) throw new Error(`no answer from GitHub, nothing recorded: look at ${label} before you post again, the review may be there`);
  if (posted.code !== 0) throw new Error(`GitHub did not take the review of ${label}, nothing recorded: ${(posted.err || posted.out).trim()}`);
  const url = posted.out.trim().split("\n").at(-1) ?? "";

  const how = formal ? (form.verdict === "approve" ? "Approve" : "Request Changes") : `comment${own ? " (own PR)" : ""}`;
  mkdirSync(P("reviews"), { recursive: true });
  if (!existsSync(file)) writeFileSync(file, `# ${label}\n`);
  appendFileSync(file, ledgerEntry(form, problems, { task, agent, how, url, date: now().slice(0, 10), card: facts.card }));

  const done = [`posted ${MARK[form.verdict]} ${how} on ${label} at ${form.head.slice(0, 9)}: ${url}`, `ledger: ${relative(ROOT, file)}`, found];
  const labels = await syncLabel(cfg, repo, number, form.verdict, gh, run);
  if (labels.error) throw new Error(`${done.join("\n")}\nthe label is not set, set it by hand and do not post again: ${labels.error}`);
  return [...done, `label: ${labels.said}`].join("\n");
}

async function syncLabel(cfg: Cfg, repo: string, number: number, verdict: ReviewForm["verdict"], gh: GhRunner, run: typeof runBounded): Promise<{ said?: string; error?: string }> {
  const script = said(cfg.review?.labels) ? P(cfg.review.labels) : "";
  if (script) {
    const r = await run([shellBash(), script, repo, String(number)], 3 * 60_000);
    const out = r.out.trim();
    return r.code !== 0 || /\bfail/.test(out) ? { error: (out || r.err).trim() || `exit ${r.code}` } : { said: out || "already right" };
  }
  if (verdict === "comment") return { said: "unchanged" };
  const [on, off] = verdict === "approve" ? ["Approved", "Request Changes"] : ["Request Changes", "Approved"];
  const r = await gh(["pr", "edit", String(number), "-R", repo, "--add-label", on, "--remove-label", off]);
  return r.code === 0 ? { said: on } : { error: (r.err || r.out).trim() };
}
