/** The images and videos of a Markdown document. */
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { isVideo } from "./hub";

/** A URL an image loads from: an email's `cid:` or a path in a repository is none. */
export const loadable = (src: string) => /^(https?|data|blob|file):/i.test(src);

/** The name of the document node that is a video; its `src` attribute is the URL. */
export const VIDEO = "noop-video";

/** An uploaded file of GitHub's, which carries no extension. */
const GITHUB_ASSET = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/i;

/**
 * `<video src>` and `<video><source src>` as an image named `VIDEO`, which `withVideos` makes a video: the document
 * parser drops the element. Code keeps its text.
 */
export function videoTags(text: string): string {
  if (!/<video\b/i.test(text)) return text;
  return text
    .split(/(^```[\s\S]*?^```|`[^`\n]*`)/m)
    .map((part, i) => i % 2 ? part : part.replace(/<video\b[^>]*?(?:\/>|>(?:(?!<video\b)[\s\S])*?<\/video>)/gi, (tag) => {
      const src = tag.match(/<(?:video|source)\b[^>]*?\ssrc\s*=\s*["']?([^"'\s>]+)/i)?.[1];
      return src ? `![${VIDEO}](<${src}>)` : tag;
    }))
    .join("");
}

/** `inline`: in a line of text or a table cell, where it is a small one. */
const node = (src: string, inline = true) => ({ type: "custom" as const, name: VIDEO, attributes: { src, ...(inline ? { inline: "1" } : {}) } as Record<string, string> });
const blank = (i: TextViewInline) => i.type === "break" || (i.type === "text" && !i.text.trim());

/** The one thing a paragraph or a table cell holds: a bare link to a video, as GitHub plays it. */
function loneVideo(content: TextViewInline[]): string | null {
  const only = content.filter((i) => !blank(i));
  const link = only.length === 1 ? only[0] : undefined;
  if (link?.type !== "link") return null;
  const words = link.content.map((i) => (i.type === "text" ? i.text : "")).join("");
  // GitHub writes an uploaded image as `![]()` and a video as its bare link
  return words === link.url && (isVideo(link.url) || GITHUB_ASSET.test(link.url)) ? link.url : null;
}

function inlines(content: TextViewInline[]): TextViewInline[] {
  const lone = loneVideo(content);
  if (lone) return [node(lone)];
  return content.map((i): TextViewInline => {
    if (i.type === "image" && (i.alt === VIDEO || isVideo(i.src))) return node(i.src);
    return "content" in i && Array.isArray(i.content) ? ({ ...i, content: inlines(i.content) } as TextViewInline) : i;
  });
}

function blocks(list: TextViewBlock[]): TextViewBlock[] {
  return list.map((b): TextViewBlock => {
    switch (b.type) {
      case "paragraph": {
        const content = inlines(b.content);
        const only = content.filter((i) => !blank(i));
        const one = only.length === 1 ? only[0] : undefined;
        return one?.type === "custom" && one.name === VIDEO ? node(one.attributes?.src ?? "", false) : { ...b, content };
      }
      case "blockquote":
      case "details":
        return { ...b, children: blocks(b.children) };
      case "list":
        return { ...b, items: b.items.map((it) => ({ ...it, children: blocks(it.children) })) };
      case "table": {
        const cell = <C extends { content: TextViewInline[] }>(c: C): C => ({ ...c, content: inlines(c.content) });
        return { ...b, head: b.head.map(cell), rows: b.rows?.map((r) => r.map(cell)) };
      }
      default:
        return b;
    }
  });
}

/** The document with its videos as `VIDEO` nodes. */
export const withVideos = <D extends TextViewDocument>(doc: D): D => ({ ...doc, blocks: blocks(doc.blocks) });

/** Every image and video of a document in reading order, for the viewer to page through. An image in a link is the link's. */
export function mediaOf(doc: TextViewDocument): { src: string; video: boolean }[] {
  const out: { src: string; video: boolean }[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    const n = value as Record<string, unknown> & { type?: string };
    if (n.type === "link") return;
    if (n.type === "image") { if (loadable(String(n.src))) out.push({ src: String(n.src), video: false }); }
    else if (n.type === "custom" && n.name === VIDEO) out.push({ src: String((n.attributes as Record<string, string>).src), video: true });
    else for (const key of ["summary", "content", "children", "items", "head", "rows"]) walk(n[key]);
  };
  walk(doc.blocks);
  return out;
}
