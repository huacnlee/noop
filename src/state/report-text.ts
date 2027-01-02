/** Longer than this (a CJK character counts 2, a link LINK), a paragraph is broken up between sentences. */
const LONG = 240;
/** The least a paragraph made that way holds, except the first: it opens with the outcome, which stands alone. */
const PART = 90;
/** The app shows a GitHub link by its short name ("nsh#747"). */
const LINK = 10;

const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;
/** A heading, a quote, a list item, a table row, an indented line: Markdown with a shape of its own. */
const SHAPED = /^(?:\s*(?:[-*+]|\d+[.)])\s|#{1,6}\s|>|\||\s{2,}|\s*<)/;
const WAITING = /^(等待|Waiting on)\s*[:：]\s*/;

function weight(text: string): number {
  const t = text.replace(/https?:\/\/[\w\-.~:/?#@!$&*+,;=%]+/g, "x".repeat(LINK));
  return t.length + (t.match(WIDE)?.length ?? 0);
}

/** The sentences of a line. None ends inside brackets, quotes, code, bold text or a link. */
function sentences(line: string): string[] {
  const out: string[] = [];
  let from = 0, depth = 0, code = false, bold = false, italic = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "`") { code = !code; continue; }
    if (code) continue;
    if (c === "*" && line[i + 1] === "*") { bold = !bold; i++; continue; }
    // "*" opens emphasis before a word and closes it after one; "3 * 4" does neither
    if (c === "*" && (italic ? /\S/.test(line[i - 1] ?? "") : /\S/.test(line[i + 1] ?? "") && line.includes("*", i + 2))) { italic = !italic; continue; }
    if ("([（【「『“《".includes(c)) { depth++; continue; }
    if (")]）】」』”》".includes(c)) { depth = Math.max(0, depth - 1); continue; }
    if (depth || bold || italic) continue;
    // a full stop in Latin text ends a sentence only after a word of three letters or a digit: not "e.g. X", "vs. Y"
    const ends = "。！？".includes(c) ? !"。！？".includes(line[i + 1] ?? "")
      : ".!?".includes(c) && /^\s+[A-Z]/.test(line.slice(i + 1, i + 6)) && /(?:[A-Za-z]{3}|\d|[)\]`])$/.test(line.slice(Math.max(0, i - 3), i));
    if (!ends) continue;
    out.push(line.slice(from, i + 1).trim());
    from = i + 1;
  }
  const rest = line.slice(from).trim();
  if (rest) out.push(rest);
  return out;
}

function paragraphs(line: string): string[] {
  if (weight(line) <= LONG) return [line];
  const [first, ...rest] = sentences(line);
  const out = [first];
  let part = "";
  for (const s of rest) {
    part += part && /[.!?]$/.test(part) ? ` ${s}` : s;
    if (weight(part) >= PART) { out.push(part); part = ""; }
  }
  if (!part) return out;
  // a short end joins the paragraph before it, unless that is the outcome
  if (out.length > 1 && weight(part) < PART / 2) out[out.length - 1] += /[.!?]$/.test(out[out.length - 1]) ? ` ${part}` : part;
  else out.push(part);
  return out;
}

/**
 * An agent's message, laid out for reading. Its words stay as written; only the breaks between them change: a paragraph
 * that runs on is broken up between sentences, and what the task waits on stands by itself.
 *
 * `task` is for a message about a task, whose title the hub puts on the line above the text: that line is dropped where
 * the page already shows it (`task.title`), and is bold elsewhere.
 */
export function reportText(text: string, task?: { title?: string }): string {
  const lines = text.trim().split("\n");
  const out: string[] = [];
  const next = lines[1]?.trim();
  if (task && next) {
    const first = lines[0].trim();
    if (first === task.title?.trim()) lines.shift();
    else if (!SHAPED.test(lines[0]) && !LIST.test(next) && !/[。.!！?？:：*]$|\*/.test(first) && weight(first) <= LONG) {
      out.push(`**${first}**`, "");
      lines.shift();
    }
  }
  let fence = "";
  for (const line of lines) {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? "" : mark;
    if (fence || mark || !line.trim() || SHAPED.test(line) || line.includes("|")) { out.push(line); continue; }
    const wait = line.match(WAITING);
    const parts = paragraphs(wait ? line.slice(wait[0].length) : line);
    if (wait) parts[0] = wait[1] === "等待" ? `**等待**：${parts[0]}` : `**${wait[1]}:** ${parts[0]}`;
    const apart = !!wait || parts.length > 1;
    if (apart && out.length && out[out.length - 1] !== "") out.push("");
    out.push(parts.join("\n\n"));
    if (apart) out.push("");
  }
  return out.join("\n").trim();
}
