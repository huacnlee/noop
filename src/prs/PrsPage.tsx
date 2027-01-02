/**
 * Pull Requests Decision Workspace.
 *
 * Calm, editorial, non-technical layout inspired by Noob's executive decision sheets and Nex's refined precision:
 * - Left column: serene PR list with a compact single-row segmented filter, on-demand search toggle, clean 2-line rows,
 *   and unmistakable high-contrast green `Approved` / red `Request Changes` pills (derived strictly from authoritative
 *   GitHub reviews + trusted local Noop `reviews/` ledger — never spoofable labels).
 * - Right column: generous editorial decision sheet:
 *   1. Human header (author, repo#number, clean title, authoritative verdict).
 *   2. Exception-only risk callout (Public API change or Performance regression — silent when clean).
 *   3. Private Noop internal review conclusion as clean readable prose (never boxed like a log console).
 *   4. Compact collapsible PR summary, below that conclusion.
 *   5. One crisp inset-grouped Evidence card linking GitHub PR (with branch/diff stats tucked quietly here),
 *      linked Noop Tasks, private Markdown reports, open decision card, and quiet collapsed CI details.
 *   6. Concise "How we got here" timeline.
 *   7. Balanced single-row bottom action bar with numbered shortcuts (`1 / 2 / 3`) that never wraps.
 */
import type { HeaderItem, InputRef, JSX, ViewRef, ViewStyle } from "nsh";
import { cleanup, computed, effect, Image, Keyboard, keyboardFrame, keymap, List, openUrl, reduceMotion, safeArea, Scroll, signal, Storage, Text, untracked, View, type ScrollRef } from "nsh";
import { Dialog, Input as BaseInput, Menu, Submenu, TextView } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import { layers } from "../state/layers";
import { parseHubMarkdown } from "../state/markdown";
import { messageBlocks } from "../state/message-links";
import { reportText } from "../state/report-text";
import { VIDEO } from "../state/markdown-media";
import { MarkdownImage, MarkdownVideo } from "../ui/markdown-media";
import { MediaMenu, openMedia } from "../ui/media-viewer";
import { taskConversation, type HubEvent, type TaskInfo } from "../state/hub";
import { ANSWER_MS, awaitingAnswer, openProposal } from "../state/discuss";
import { attachmentName, isDoc, isImage } from "../state/files";
import { flatButtonState, glassSuccessInk, liquidGlassButton } from "../ui/glass";
import type { IconName } from "../ui/icons";
import { menuBox, menuEnter, MenuPanel, menuRow, menuRowCorner, menuRowHover, MenuRow, MenuSep } from "../ui/menu";
import { L } from "../state/i18n";
import {
  filterPrs,
  hasPrRisk,
  isPrMergeRequested,
  isPrReadyToMerge,
  isStaleRc,
  prCounts,
  type PrActionKind,
  type PrDiscussionItem,
  type PrFilter,
  type PrItem,
  type PrMergeMethod,
  type PrPrivateReport,
  type PrSnapshot,
  prStarTasks,
  shortRepoName,
} from "../state/prs";
import {
  alpha,
  Badge,
  Button,
  CloseButton,
  colors,
  composerField,
  composerRow,
  controlMetrics,
  corner,
  duration,
  focusRing,
  FormSheet,
  Icon,
  IconButton,
  Input,
  isDark,
  mono,
  SearchField,
  Segmented,
  Spinner,
  Switch,
  Waiting,
  tints,
  touch,
  usesFormSheet,
} from "../ui";
import { starColor, starLabel } from "../ui/star";
import { cleanTitle, createPrMerge, fieldBox, fieldHint, markPrAction, mergeLabel, prActionOn, prActionOnLabel, prHeld, PrMergeDialog, prPending, sendPrAction, tellPrOp } from "./merge";

export type PrsHubBridge = {
  prs: () => PrSnapshot;
  /** Authoritative configured repos from Settings (keeps the Dropdown Menu 100% in sync with Settings → GitHub). */
  configuredRepos?: () => string[];
  events?: () => HubEvent[];
  api: (method: string, path: string, body?: unknown) => Promise<{ ok: boolean; status: number; data: Record<string, unknown> }>;
  onRefresh: (force?: boolean, repo?: string) => Promise<void>;
  onLoadPrs?: () => Promise<void>;
  onLoadDetail?: (repo: string, number: number) => Promise<void>;
  /** `act`: an agreed step to carry out, not something to talk about. */
  onSendToTask?: (taskId: string, text: string, act?: boolean) => Promise<void>;
  /** A sender's name as the chat shows it. */
  nameOf?: (from: string) => string;
  pendingPrOps?: () => Record<string, { kind: "merge" | "override"; at: number; opId?: string }>;
  prOpSettled?: () => { prId: string; kind: "merge" | "override"; ok: boolean; /** The PR left the open ones with it. */ gone?: boolean; message: string; at: number } | null;
  onMarkPrOpPending?: (prId: string, kind: "merge" | "override", opId?: string) => void;
  onClearPrOpPending?: (prId: string) => void;
  onPatchPrOptimistic?: (prId: string, patch: Partial<PrItem>) => void;
  onOpenTask: (id: string) => void;
  onOpenDocFile: (path: string) => void;
  onOpenMediaDoc: (path: string, name: string) => void;
  /** The owner's starred tasks: a PR's star is its task's. Absent or not ready (an older hub): no star is offered. */
  stars?: { ready: () => boolean; has: (id: string) => boolean; toggle: (t: { id: string; title: string; agent: string; state: string }) => Promise<void> };
  /** A hub media path as a URL the app can load. */
  mediaSrc?: (path: string) => string;
  onOpenDecision: (id: string) => void;
  onOpenGithubSettings?: () => void;
  onToast?: (msg: string, tone?: "success" | "danger") => void;
};

function cleanProse(raw: string): string {
  return raw
    .replace(/^[\s✅❌⚠️💡🟢🔴🟡]+/u, "")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

/** A PR body without the "## Description" it opens with (GitHub templates do): the card it is shown in has that title. */
export function descriptionBody(raw: string): string {
  let rest = raw.trimStart();
  // a template's leading comments, found by index: the text is anyone's, and a pattern over it could run for seconds
  while (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->");
    if (end < 0) break;
    rest = rest.slice(end + 3).trimStart();
  }
  const title = /^#{1,6}[ \t]+(?:description|描述)[ \t]*(?:\r?\n|$)/i.exec(rest);
  return (title ? rest.slice(title[0].length) : raw).trim();
}

function agoShort(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return L("just now", "刚刚");
  if (min < 60) return L(`${min}m`, `${min}分钟前`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return L(`${hr}h`, `${hr}小时前`);
  const d = Math.floor(hr / 24);
  return L(`${d}d`, `${d}天前`);
}

function agoPhrase(iso: string | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return L("just now", "刚刚");
  if (min < 60) return L(`${min}m ago`, `${min} 分钟前`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return L(`${hr}h ago`, `${hr} 小时前`);
  const d = Math.floor(hr / 24);
  return L(`${d}d ago`, `${d} 天前`);
}

/** High-contrast scannable pill matching the owner's workflow (green Approved / red Request Changes). */
function PrVerdictPill(props: { pr: PrItem }) {
  const kind = () => {
    const p = props.pr;
    if (p.isDraft) return "draft" as const;
    if (p.reviewStatus === "approved") return "approved" as const;
    if (p.reviewStatus === "changes_requested") return "rc" as const;
    if (p.reviewStatus === "needs_decision") return "decision" as const;
    return "none" as const;
  };
  const rcLabel = () =>
    isStaleRc(props.pr)
      ? L(`Request Changes · ${props.pr.staleRcDays}d`, `Request Changes · ${props.pr.staleRcDays}天`)
      : "Request Changes";
  const pill = (bg: string, fg: string, icon: Parameters<typeof Icon>[0]["name"] | null, label: string) => (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 24,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderCurve: "circular",
        backgroundColor: bg,
      }}
    >
      <If when={icon !== null}>
        <Icon name={icon!} size={13} tint={fg} />
      </If>
      <Text style={{ fontSize: 12, fontWeight: "600", color: fg }}>{label}</Text>
    </View>
  );
  return (
    <>
      <If when={kind() === "draft"}>{pill(alpha(colors.text, 0.06), colors.muted, null, "Draft")}</If>
      <If when={kind() === "approved"}>{pill(tints.up, colors.up, "check-circle", "Approved")}</If>
      <If when={kind() === "rc"}>{pill(tints.danger, colors.danger, "x-circle", rcLabel())}</If>
      <If when={kind() === "decision"}>{pill(tints.warn, colors.warn, "clock", L("Needs call", "待拍板"))}</If>
    </>
  );
}

/** Compact per-repo PR count helper for the project dropdown menu. */
function repoPrCount(items: PrItem[], repo: string): number {
  let n = 0;
  for (const p of items) if (p.repo === repo) n++;
  return n;
}

const AVATAR_TONES = ["#4f6d9a", "#5f7d6e", "#8c6d5a", "#6e6292", "#4c7b8b", "#8a5c72"];
function avatarFallbackBg(login: string): string {
  let h = 0;
  for (let i = 0; i < login.length; i++) h = (h * 31 + login.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}

/** Crisp circular GitHub avatar with deterministic initial monogram fallback underneath. */
function GithubAvatar(props: { login: string; avatarUrl?: string; size?: number }) {
  const sz = props.size ?? 28;
  const cleanLogin = () => props.login.replace(/\[bot\]$/i, "").trim();
  const uri = () => {
    if (props.avatarUrl) return props.avatarUrl;
    const handle = cleanLogin();
    if (!handle || handle === "unknown" || !/^[\w-]+$/.test(handle)) return "";
    return `https://github.com/${handle}.png?size=64`;
  };
  const initial = () => (cleanLogin()[0] ?? "?").toUpperCase();
  return (
    <View
      style={{
        width: sz,
        height: sz,
        borderRadius: sz / 2,
        borderCurve: "circular",
        overflow: "hidden",
        backgroundColor: avatarFallbackBg(props.login),
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        borderWidth: 0.5,
        borderColor: alpha(colors.text, isDark() ? 0.16 : 0.10),
      }}
    >
      <Text style={{ fontSize: Math.max(9, Math.round(sz * 0.42)), fontWeight: "600", color: "#ffffff" }}>
        {initial()}
      </Text>
      <If when={!!uri()}>
        <Image
          src={uri()}
          accessibilityLabel={props.login}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: sz,
            height: sz,
            borderRadius: sz / 2,
            objectFit: "cover",
          }}
        />
      </If>
    </View>
  );
}

/** Native Markdown renderer using NSH `TextView` (headings, inline code, code blocks, GFM tables, lists, clickable links).
 *  `chat`: the text is a message, which keeps its line breaks and shortens GitHub links, not a document. */
function PrMarkdown(props: { text: string; compact?: boolean; chat?: boolean; testID?: string }) {
  const fs = () => (props.compact ? 13.5 : 14);
  const lh = () => (props.compact ? 21 : 22);
  // Every push of the PR list makes new PR objects: parse again only when the text itself changed.
  const text = computed(() => props.text);
  const doc = computed(() => {
    const d = parseHubMarkdown(text(), !props.chat);
    return props.chat ? { ...d, blocks: messageBlocks(d.blocks) } : d;
  });
  return (
    <View testID={props.testID} style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}>
      <TextView
        document={doc()}
        selectable
        renderImage={(image, context) => <MarkdownImage image={image} linked={!!context.link} doc={doc} />}
        renderCustom={(node) => node.name === VIDEO ? <MarkdownVideo src={node.attributes?.src ?? ""} inline={!!node.attributes?.inline} doc={doc} /> : null}
        onLinkPress={({ url }) => {
          if (/^(https?|mailto):/i.test(url)) void openUrl(url).catch(() => {});
        }}
        classes={{ heading: "mt-2.5 first:mt-0" }}
        styles={{
          root: { width: "100%", minWidth: 0, gap: props.compact ? 7 : 9, fontSize: fs(), lineHeight: lh(), color: colors.text },
          code: { fontFamily: mono, fontSize: props.compact ? 12.5 : 13, color: colors.text, backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.065) },
          emphasis: { fontStyle: "normal", fontWeight: "600" },
          link: { color: colors.accent },
          // A section of the card, below the PR's own title: the defaults (27, 20, 17) compete with it.
          heading1: { fontSize: 17, lineHeight: 24 },
          heading2: { fontSize: 15.5, lineHeight: 22 },
          heading3: { fontSize: 14.5, lineHeight: 21 },
          heading4: { fontSize: fs(), lineHeight: lh() },
          heading5: { fontSize: fs(), lineHeight: lh() },
          heading6: { fontSize: fs(), lineHeight: lh() },
        }}
      />
    </View>
  );
}

/** One refined row in the inset-grouped Evidence card (Noob-style calm hierarchy). */
/** What a message of the task brought along: pictures as thumbnails, reports as files that open in the reader. */
function ChatFiles(props: { files: string[]; bridge: PrsHubBridge }) {
  const images = () => (props.bridge.mediaSrc ? props.files.filter(isImage) : []);
  const docs = () => props.files.filter((f) => !isImage(f) && isDoc(f));
  const zoom = (file: string) => void openMedia(images().map((f) => ({ src: props.bridge.mediaSrc!(f), name: attachmentName(f) })), images().indexOf(file));
  return (
    <If when={images().length + docs().length}>
      <View testID="pr-chat-files" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
        <Each of={images()} key={(f) => f}>
          {(f) => (
            <MediaMenu src={props.bridge.mediaSrc!(f())} name={attachmentName(f())} onZoom={() => zoom(f())}>
              <View role="button" accessibilityLabel={L(`View ${attachmentName(f())}`, `查看 ${attachmentName(f())}`)} onPress={() => zoom(f())} focusVisibleStyle={focusRing()} style={{ borderRadius: corner.item, cursor: "zoom-in" }}>
                <Image src={props.bridge.mediaSrc!(f())} accessibilityLabel="" style={{ width: 168, height: 112, borderRadius: corner.item, backgroundColor: colors.inset, objectFit: "cover" }} />
              </View>
            </MediaMenu>
          )}
        </Each>
        <Each of={docs()} key={(f) => f}>
          {(f) => (
            <View role="button" testID={`pr-chat-doc-${attachmentName(f())}`} onPress={() => props.bridge.onOpenMediaDoc(f(), attachmentName(f()))}
              hoverStyle={{ backgroundColor: alpha(colors.text, 0.08) }} focusVisibleStyle={focusRing()}
              style={{ height: touch ? 40 : 30, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, borderRadius: corner.item, borderCurve: "continuous", backgroundColor: alpha(colors.text, isDark() ? 0.05 : 0.035), cursor: "default" }}>
              <Icon name="document" size={14} tint={colors.muted} />
              <Text style={{ flexShrink: 1, fontSize: 12.5, color: colors.text, numberOfLines: 1 }}>{attachmentName(f())}</Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

function EvidenceRow(props: {
  icon: Parameters<typeof Icon>[0]["name"];
  iconTint?: string;
  title: string;
  subtitle?: string;
  trailing?: string;
  first?: boolean;
  onPress?: () => void;
  chevron?: boolean;
  testID?: string;
}) {
  return (
    <View
      role={props.onPress ? "button" : undefined}
      testID={props.testID}
      onPress={props.onPress}
      hoverStyle={props.onPress ? { backgroundColor: colors.glassHover } : undefined}
      activeStyle={props.onPress ? { backgroundColor: colors.glassPressed } : undefined}
      focusVisibleStyle={props.onPress ? focusRing() : undefined}
      style={{
        minHeight: touch ? 52 : 48,
        paddingHorizontal: 16,
        paddingVertical: 11,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        cursor: "default",
      }}
    >
      {/* Inset hairline divider aligned to text column */}
      <If when={!props.first}>
        <View style={{ position: "absolute", top: 0, left: 44, right: 0, height: 0.5, backgroundColor: colors.line }} />
      </If>
      <View style={{ width: 18, alignItems: "center" }}>
        <Icon name={props.icon} size={16} tint={props.iconTint ?? colors.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: touch ? 15 : 13.5, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>{props.title}</Text>
        <If when={props.subtitle}>
          <Text style={{ fontSize: touch ? 13 : 12.5, color: colors.muted, numberOfLines: 1 }}>{props.subtitle}</Text>
        </If>
      </View>
      <If when={props.trailing}>
        <Text style={{ fontSize: 12.5, color: colors.faint, fontFamily: /^[TD]-/.test(props.trailing!) ? mono : undefined, fontVariant: ["tabular-nums"] }}>{props.trailing}</Text>
      </If>
      <If when={props.chevron !== false && !!props.onPress}>
        <Icon name="chevron" size={14} tint={colors.faint} />
      </If>
    </View>
  );
}

/** How much of a long description shows before "Show more". */
const DESC_PREVIEW = 320;
/** A description this little longer than the preview shows in full: a button that reveals two lines is not worth a press. */
const DESC_SLACK = 72;
/** The preview's last lines fade out over this many points instead of being cut through. */
const DESC_FADE = 72;

const LAST_REPO_KEY = "noop.prs.lastRepo";
const LAST_FILTER_KEY = "noop.prs.lastFilter";
const VALID_FILTERS = new Set<PrFilter>(["ready", "merging", "conflicts", "changes", "pending"]);
let rememberedRepo = "";
let rememberedFilter: PrFilter = "ready";
/** What was typed for each PR and not sent: kept as its page closes, or as the detail moves beside the list. */
const drafts = new Map<string, string>();

/** What a page on a phone shows in the navigation bar instead of in its own content. */
export type PrsBar = {
  /** Replaces the page's title. */
  title?: () => JSX.Element;
  /** The buttons at the bar's trailing end, first at the edge. iOS draws them, and their menus, itself. */
  items: () => HeaderItem[];
  /** The same as views, for where the system draws no bar (tests without a window). */
  right: () => JSX.Element;
};

/**
 * The list with the selected PR beside it (`wide`), the list by itself, or one PR by itself (`alone`), as the page the
 * list opens where there is no room for both. The app owns the selection: with the list by itself, it opens that page.
 */
export function PrsPage(props: {
  bridge: PrsHubBridge;
  wide: boolean;
  alone?: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** The PR shown by itself is no longer there (merged, closed). */
  onGone?: () => void;
  /** Given, and the list or the PR has the page to itself: its actions go to the page's navigation bar (null: none any more). */
  onBar?: (bar: PrsBar | null) => void;
}) {
  const b = props.bridge;
  const inBar = () => !props.wide && !!props.onBar;
  /** Shows `bar` in the page's navigation bar for as long as the caller is there. */
  const useBar = (bar: PrsBar) => effect(() => {
    if (!inBar()) return;
    untracked(() => props.onBar!(bar));
    cleanup(() => untracked(() => props.onBar?.(null)));
  });
  const filter = signal<PrFilter>(rememberedFilter);
  const savedRepo = signal<string>(rememberedRepo);
  const query = signal("");
  const searchOpen = signal(false);
  let searchRef: InputRef | undefined;
  const detailTab = signal<"overview" | "chat" | "details">("overview");
  const descExpanded = signal(false);
  const descHeight = signal(0);
  const descLong = () => descHeight() > DESC_PREVIEW + DESC_SLACK;
  const descHover = signal(false);
  let descCard: ViewRef | undefined;
  const toggleDescription = () => {
    const open = !descExpanded();
    descExpanded.set(open);
    // Closing from the end of a long text: back to the card, not to whatever moves up into its place.
    if (!open) descCard?.reveal({ vertical: "nearest", animated: false });
  };
  const detailZoomed = signal(false);
  const zoomed = () => props.wide && detailZoomed();
  const ciExpanded = signal(true);
  const roundsExpanded = signal(false);
  const busyOp = signal<string | null>(null);
  const splitHover = signal<"left" | "right" | null>(null);
  const feedback = signal<{ tone: "info" | "success" | "danger"; text: string } | null>(null);

  // Embedded PR Task Chat & persistent bottom composer state
  const composerText = signal("");
  const composerFocused = signal(false);
  const composerHeight = signal(66);
  const composerSending = signal(false);
  // The chat follows its end as the keyboard comes and goes, as the main one does; read further up, it stays there.
  let detailScroll: ScrollRef | undefined;
  const detailAt = { offset: 0, viewport: 0, content: 0 };
  // On its way there, it counts as there: a keyboard's suggestion bar changes the height again before the scroll ends.
  let endingUntil = 0;
  const chatToEnd = () => {
    endingUntil = Date.now() + 500;
    setTimeout(() => detailScroll?.scrollToEnd({ animated: !reduceMotion() }), 40);
  };
  effect(() => {
    keyboardFrame().height;
    // the sizes are still those from before the keyboard moved
    if (untracked(detailTab) === "chat" && (Date.now() < endingUntil || detailAt.content - detailAt.offset - detailAt.viewport <= 24)) chatToEnd();
  });
  /** The box holds an agreed step: sent, it is done rather than discussed. */
  const acting = signal(false);
  const clockTick = signal(0);
  let composerInput: InputRef | undefined;
  const activeChatTaskId = signal<string | null>(null);
  const taskHistory = signal<{ id: string; events: HubEvent[]; decisions: string[]; loading: boolean; task?: TaskInfo }>({
    id: "",
    events: [],
    decisions: [],
    loading: false,
  });
  const localChat = signal<HubEvent[]>([]);
  let localChatSeq = 0;

  // Restore last selected repository & filter tab from local storage
  let filterPicked = false;
  effect(() => {
    void Storage.getItem(LAST_REPO_KEY).then((v) => {
      if (v && !untracked(savedRepo)) {
        rememberedRepo = v;
        savedRepo.set(v);
      }
    }).catch(() => {});
    void Storage.getItem(LAST_FILTER_KEY).then((saved) => {
      const v = saved === "stale_rc" ? "changes" : saved; // its name before the list held every Request Changes
      if (!filterPicked && v && VALID_FILTERS.has(v as PrFilter)) {
        rememberedFilter = v as PrFilter;
        filter.set(v as PrFilter);
      }
    }).catch(() => {});
  });

  const pickFilter = (next: PrFilter) => {
    filterPicked = true;
    rememberedFilter = next;
    filter.set(next);
    void Storage.setItem(LAST_FILTER_KEY, next).catch(() => {});
  };

  // Dialog states
  const merge = createPrMerge(b, (text) => feedback.set(text ? { tone: "danger", text } : null));
  const mergeMethod = merge.method;
  const editTitleOpen = signal(false);
  const editTitleDraft = signal("");
  const overrideOpen = signal(false);
  const overrideTarget = signal<"approved" | "changes_requested">("changes_requested");
  const overrideReason = signal("");
  const overrideDispatch = signal(true);
  /** Apply was pressed on a Request Changes without a reason: the dialog asks for one once, and the next press goes on without. */
  const overrideAsked = signal(false);
  let overrideAskedAt = 0;
  let overrideReasonRef: InputRef | undefined;
  const reasonMissing = () => overrideAsked() && overrideTarget() === "changes_requested" && !overrideReason().trim();

  const snap = () => b.prs();
  // Single source of truth: follow Settings → GitHub repository list strictly (never pollute with stray PR repos)
  const reposList = computed(() => {
    const fromSettings = b.configuredRepos?.() ?? [];
    const base = fromSettings.length > 0 ? fromSettings : (snap().repos ?? []);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const r of base) {
      const k = r.trim().toLowerCase();
      if (k && !seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
  });

  // Single-project view: prefer remembered last repo if valid, otherwise default to the first configured repo
  const activeRepo = computed(() => {
    const list = reposList();
    if (!list.length) return "";
    const pref = savedRepo();
    return pref && list.includes(pref) ? pref : list[0];
  });

  const pickRepo = (repo: string) => {
    rememberedRepo = repo;
    savedRepo.set(repo);
    void Storage.setItem(LAST_REPO_KEY, repo).catch(() => {});
    // Reset selection so the newly picked project selects its top PR cleanly
    props.onSelect(null);
  };

  // Lazy per-repo sync: only fetch the currently selected repo if not synced yet (never burst all 8 repos!)
  const autoSyncedRepos = new Set<string>();
  effect(() => {
    const r = activeRepo();
    const s = snap();
    if (!r) {
      if (!s.updatedAt && !s.refreshing && !autoSyncedRepos.has("__init__")) {
        autoSyncedRepos.add("__init__");
        void b.onRefresh(false);
      }
      return;
    }
    const repoFresh = Boolean(s.repoUpdatedAt?.[r] || (s.updatedAt && s.items.some((x) => x.repo === r)));
    if (!repoFresh && !s.refreshing && !autoSyncedRepos.has(r)) {
      autoSyncedRepos.add(r);
      void b.onRefresh(false, r);
    }
  });

  const repoItems = computed(() => {
    const r = activeRepo();
    return r ? snap().items.filter((p) => p.repo === r) : snap().items;
  });
  const counts = computed(() => prCounts(repoItems()));
  const filtered = computed(() =>
    filterPrs(repoItems(), { filter: filter(), query: query() }),
  );

  // Preserve selection by domain ID across filter/refresh; auto-select first on wide desktop
  // By itself, a PR stays open when its state moves it to another filter
  const alonePr = computed<PrItem | null>(() => (props.alone && snap().items.find((p) => p.id === props.selectedId)) || null);
  // ...and once it is merged or closed, its page keeps showing it until the page is gone: not empty behind a closing sheet
  let lastAlone: PrItem | null = null;
  const current = computed<PrItem | null>(() => {
    const id = props.selectedId;
    if (props.alone) return (lastAlone = alonePr() ?? lastAlone);
    if (!props.wide) return null;
    const list = filtered();
    if (id) {
      const hit = list.find((p) => p.id === id);
      if (hit) return hit;
    }
    return list[0] ?? null;
  });

  // The room beside the list is gone (an iPad turned, a window narrowed): the PR picked there, if it is the one showing,
  // opens as its own page.
  let beside: string | null = null;
  effect(() => {
    if (props.wide) { beside = current()?.id ?? null; return; }
    const id = beside;
    beside = null;
    if (id) untracked(() => { if (id === props.selectedId) props.onSelect(id); });
  });

  let shown = false;
  effect(() => {
    if (!props.alone) return;
    if (alonePr()) shown = true;
    else if (shown) { shown = false; untracked(() => props.onGone?.()); }
  });

  // Auto-exit zoom if there is no PR selected (e.g. after merging the last item in a filter)
  effect(() => {
    if (detailZoomed() && !current()) detailZoomed.set(false);
  });

  // Escape restores split view while zoomed (only when no modal dialog is open)
  effect(() => {
    if (touch || !zoomed() || layers().length || editTitleOpen() || overrideOpen()) return;
    const unbind = keymap.bind({ escape: () => detailZoomed.set(false) }, { when: "always" });
    cleanup(unbind);
  });

  // Reset per-PR toggles, align merge method, and hydrate full discussions/CI on demand when opening a PR
  let lastPrId = "";
  effect(() => {
    const pr = current();
    // the list by itself: the PR's own page has it, so what is kept here is out of date once it is back beside the list
    if (!pr) { if (!props.wide) lastPrId = ""; return; }
    if (pr.id !== lastPrId) {
      lastPrId = pr.id;
      detailTab.set("overview");
      descExpanded.set(false);
      descHeight.set(0);
      descHover.set(false);
      ciExpanded.set(true);
      roundsExpanded.set(false);
      feedback.set(null);
      composerText.set(drafts.get(pr.id) ?? "");
      acting.set(false);
      activeChatTaskId.set(null);
      localChat.set([]);
      if (!untracked(merge.open)) merge.useDefaultMethod(pr);
    }
    if (!pr.detailFetchedAt || (pr.updatedAt && pr.detailFetchedAt < pr.updatedAt)) {
      void b.onLoadDetail?.(pr.repo, pr.number);
    }
  });

  // Load full Task conversation whenever the focused task for the current PR changes
  const focusedTaskId = computed(() => {
    const pr = current();
    if (!pr) return "";
    return activeChatTaskId() || pr.activeTask?.id || pr.linkedTasks?.[0]?.id || "";
  });
  let lastLoadedTaskId = "";
  effect(() => {
    const tid = focusedTaskId();
    if (!tid) {
      lastLoadedTaskId = "";
      taskHistory.set({ id: "", events: [], decisions: [], loading: false });
      return;
    }
    if (tid === lastLoadedTaskId) return;
    lastLoadedTaskId = tid;
    taskHistory.set({ id: tid, events: [], decisions: [], loading: true });
    void b.api("GET", `/api/tasks/get?id=${encodeURIComponent(tid)}`).then((r) => {
      if (lastLoadedTaskId !== tid) return;
      if (r.ok) {
        const events = Array.isArray(r.data.events) ? (r.data.events as HubEvent[]) : [];
        const decisions = Array.isArray(r.data.decisions) ? (r.data.decisions as string[]) : [];
        taskHistory.set({ id: tid, events, decisions, loading: false, ...(r.data.id === tid ? { task: r.data as unknown as TaskInfo } : {}) });
      } else {
        taskHistory.set({ id: tid, events: [], decisions: [], loading: false });
      }
    }).catch(() => {
      if (lastLoadedTaskId === tid) taskHistory.set({ id: tid, events: [], decisions: [], loading: false });
    });
  });

  const setDraft = (id: string, text: string) => {
    if (text) drafts.set(id, text);
    else drafts.delete(id);
    if (untracked(current)?.id === id) { composerText.set(text); if (!text.trim()) acting.set(false); }
  };

  function openEditTitle(pr: PrItem) {
    if (usesFormSheet) Keyboard.dismiss(); // the composer's keyboard would cover the sheet
    feedback.set(null); // the sheet shows this edit's own failure, not an earlier action's
    editTitleDraft.set(pr.title);
    editTitleOpen.set(true);
  }

  // Surface real GitHub merge / override completion & failure toasts strictly when the server confirms it
  let lastSettledAt = untracked(() => b.prOpSettled?.()?.at ?? 0);
  effect(() => {
    const s = b.prOpSettled?.();
    if (!s) return;
    tellPrOp(b);
    if (s.at <= lastSettledAt) return;
    lastSettledAt = s.at;
    if (!s.ok && current()?.id === s.prId) {
      feedback.set({ tone: "danger", text: s.message });
    }
  });

  const pendingKindOf = (prId: string) => prPending(b, prId);
  const isPrMerging = (prId: string) => pendingKindOf(prId) === "merge";
  const isPrOverriding = (prId: string) => pendingKindOf(prId) === "override";

  // ---- Actions
  async function submitEditTitle(pr: PrItem) {
    const next = editTitleDraft().trim();
    if (!next || busyOp()) return;
    if (next === pr.title.trim()) { editTitleOpen.set(false); return; }
    busyOp.set("title");
    feedback.set(null);
    try {
      const r = await b.api("POST", "/api/prs/title", { repo: pr.repo, number: pr.number, title: next });
      if (!r.ok) {
        feedback.set({ tone: "danger", text: String(r.data.error ?? L("Failed to update title.", "修改标题失败。")) });
      } else {
        editTitleOpen.set(false);
        b.onPatchPrOptimistic?.(pr.id, { title: next });
        const msg = L(`Updated title for ${shortRepoName(pr.repo)}#${pr.number}`, `已更新 ${shortRepoName(pr.repo)}#${pr.number} 标题`);
        b.onToast?.(msg);
      }
    } finally {
      busyOp.set(null);
    }
  }

  async function runAction(pr: PrItem, action: PrActionKind, note = "") {
    if (busyOp() || untracked(() => prHeld(b, pr.id) || prActionOn(pr, action))) return;
    busyOp.set(action);
    feedback.set(null);
    try {
      const r = await sendPrAction(b, pr, action, note);
      if (r.taskId) activeChatTaskId.set(r.taskId);
      feedback.set({ tone: r.ok ? "info" : "danger", text: r.text });
      if (r.ok) b.onToast?.(r.text);
    } finally {
      busyOp.set(null);
    }
  }

  /** Says something in the PR's conversation: answered there; an order starts the work. Without a task yet, the hub makes the one that holds it. */
  async function sendComposer(pr: PrItem) {
    const text = untracked(composerText).trim();
    if (!text || untracked(composerSending)) return;
    const act = untracked(acting);
    setDraft(pr.id, "");
    composerSending.set(true);
    feedback.set(null);
    detailTab.set("chat");

    // the conversation on screen takes it, finished task or not: the answer belongs where it was asked
    const targetTaskId = untracked(focusedTaskId);
    const tempId = `local-pr:${++localChatSeq}`;
    const optimistic: HubEvent = {
      id: tempId,
      ts: new Date().toISOString(),
      from: "owner",
      kind: "owner",
      ref: targetTaskId || pr.id,
      thread: true,
      ...(act ? { act } : {}),
      text,
    };
    localChat.update((arr) => [...arr, optimistic]);
    chatToEnd();

    try {
      if (targetTaskId && b.onSendToTask) {
        await b.onSendToTask(targetTaskId, text, act);
        activeChatTaskId.set(targetTaskId);
      } else {
        const r = await b.api("POST", "/api/prs/action", {
          repo: pr.repo,
          number: pr.number,
          action: "custom",
          note: text,
        });
        if (!r.ok) {
          setDraft(pr.id, text);
          localChat.update((arr) => arr.filter((x) => x.id !== tempId));
          feedback.set({ tone: "danger", text: String(r.data.error ?? L("Failed to dispatch instruction.", "派发指令失败。")) });
          return;
        }
        const taskId = typeof r.data.taskId === "string" ? r.data.taskId : "";
        if (taskId) {
          activeChatTaskId.set(taskId);
          localChat.update((arr) => arr.map((x) => (x.id === tempId ? { ...x, ref: taskId } : x)));
        }
      }
    } catch (e) {
      setDraft(pr.id, text);
      if (untracked(current)?.id === pr.id) acting.set(act);
      localChat.update((arr) => arr.filter((x) => x.id !== tempId));
      feedback.set({ tone: "danger", text: e instanceof Error ? e.message : String(e) });
    } finally {
      composerSending.set(false);
    }
  }

  async function submitOverride(pr: PrItem) {
    if (untracked(() => prHeld(b, pr.id))) return;
    feedback.set(null);
    const status = untracked(overrideTarget);
    const reason = untracked(overrideReason).trim();
    if (status === "changes_requested" && !reason && !untracked(overrideAsked)) {
      overrideAsked.set(true);
      overrideAskedAt = Date.now();
      overrideReasonRef?.focus();
      return;
    }
    // the second half of a double click is no answer to a question that has just come up
    if (status === "changes_requested" && !reason && Date.now() - overrideAskedAt < 600) return;
    const dispatchFix = status === "changes_requested" && untracked(overrideDispatch);
    // 0ms non-blocking close + honest "Updating…" state until GitHub confirms (never fakes removal then snaps back)
    overrideOpen.set(false);
    overrideReason.set("");
    b.onMarkPrOpPending?.(pr.id, "override");
    const undoFix = dispatchFix ? markPrAction(pr, "fix_review") : null;
    try {
      const r = await b.api("POST", "/api/prs/override", { repo: pr.repo, number: pr.number, status, reason, dispatchFix });
      if (!r.ok) {
        b.onClearPrOpPending?.(pr.id);
        undoFix?.();
        const err = String(r.data.error ?? L("Update failed.", "改判失败。"));
        feedback.set({ tone: "danger", text: err });
        b.onToast?.(err, "danger");
      } else if (r.data.queued) {
        const opId = typeof r.data.opId === "string" ? r.data.opId : undefined;
        b.onMarkPrOpPending?.(pr.id, "override", opId);
      } else {
        await b.onLoadPrs?.();
        b.onClearPrOpPending?.(pr.id);
        b.onToast?.(String(r.data.message ?? L("Review state updated.", "评审状态已更新。")));
      }
    } catch (e) {
      b.onClearPrOpPending?.(pr.id);
      undoFix?.();
      const err = e instanceof Error ? e.message : L("Update failed.", "改判失败。");
      feedback.set({ tone: "danger", text: err });
      b.onToast?.(err, "danger");
    }
  }

  function openOverride(pr: PrItem) {
    if (untracked(() => prHeld(b, pr.id))) return;
    if (usesFormSheet) Keyboard.dismiss(); // the composer's keyboard would cover the sheet
    overrideTarget.set(pr.reviewStatus === "approved" ? "changes_requested" : "approved");
    overrideReason.set("");
    overrideDispatch.set(pr.reviewStatus === "approved");
    overrideAsked.set(false);
    overrideOpen.set(true);
  }

  function openPrivateReport(r: PrPrivateReport) {
    if (r.kind === "media") b.onOpenMediaDoc(r.path, r.name);
    else b.onOpenDocFile(r.path);
  }

  // Keyboard navigation & quick action shortcuts (Alt+1 / 2 / 3 / Alt+j / Alt+k)
  effect(() => {
    if (touch) return;
    const move = (delta: number) => {
      if (untracked(layers).length) return;
      const list = untracked(filtered);
      if (!list.length) return;
      const cur = untracked(current);
      const idx = cur ? list.findIndex((x) => x.id === cur.id) : -1;
      const next = list[Math.max(0, Math.min(list.length - 1, idx < 0 ? 0 : idx + delta))];
      if (next) props.onSelect(next.id);
    };
    const act = (slot: 1 | 2 | 3) => {
      if (untracked(layers).length || untracked(editTitleOpen) || untracked(overrideOpen)) return;
      const pr = untracked(current);
      if (!pr || isPrMergeRequested(pr)) return;
      if (pr.mergeable === "CONFLICTING") {
        if (slot === 1) void runAction(pr, "resolve_conflict");
        else if (slot === 2) void runAction(pr, "resolve_conflict_and_merge");
        else if (slot === 3) openOverride(pr);
      } else if (isPrReadyToMerge(pr)) {
        if (slot === 1) merge.confirm(pr);
        else if (slot === 2) openOverride(pr);
        else if (slot === 3) void runAction(pr, "review");
      } else if (isStaleRc(pr)) {
        if (slot === 1) void runAction(pr, "followup_stale");
        else if (slot === 2) openOverride(pr);
        else if (slot === 3) detailTab.set("chat");
      } else {
        if (slot === 1) { if (!untracked(() => prActionOn(pr, "fix_review"))) void runAction(pr, "review"); }
        else if (slot === 2) openOverride(pr);
        else if (slot === 3 && !pr.isDraft) merge.confirm(pr);
      }
    };
    const unbind = keymap.bind(
      {
        "alt+j": () => move(1),
        "alt+k": () => move(-1),
        "alt+z": () => { if (!untracked(layers).length && props.wide && untracked(current)) detailZoomed.set(!untracked(detailZoomed)); },
        "alt+1": () => act(1),
        "alt+2": () => act(2),
        "alt+3": () => act(3),
      },
      { when: "always" },
    );
    cleanup(unbind);
  });

  // ---- List column (minimal, high-signal, zero redundant counts)
  const prRow = (pr: () => PrItem) => {
    const isSel = () => props.wide && current()?.id === pr().id;
    const conflict = () => pr().mergeable === "CONFLICTING";
    /** The author answered a Request Changes: the next step is the review's. */
    const pushedSince = () => pr().reviewStatus === "changes_requested" && pr().reviewStale;
    const starred = () => prStarTasks(pr(), (id) => !!b.stars?.has(id)).on;
    const pendingOp = () => pendingKindOf(pr().id);
    const merging = () => pendingOp() === "merge";
    const overriding = () => pendingOp() === "override";
    const statusIcon = (): { fg: string; icon: Parameters<typeof Icon>[0]["name"]; weight: number } => {
      const p = pr();
      // Distinct scannable semantics: Approved = green, Open = blue, RC = red, Needs call = amber, Draft = grey.
      if (p.isDraft) return { fg: colors.faint, icon: "git-pr-draft", weight: 2.2 };
      if (p.reviewStatus === "approved") return { fg: colors.up, icon: "check-circle", weight: 2.5 };
      if (p.reviewStatus === "changes_requested") return { fg: colors.danger, icon: "x-circle", weight: 2.5 };
      if (p.reviewStatus === "needs_decision") return { fg: colors.warn, icon: "clock", weight: 2.35 };
      return { fg: colors.info, icon: "git-pr", weight: 2.3 };
    };
    const rowBg = (): ViewStyle =>
      isSel()
        ? {
            backgroundColor: alpha(colors.text, isDark() ? 0.10 : 0.065),
          }
        : {};
    return (
      <View
        role="button"
        testID={`pr-row-${pr().repo.replace("/", "-")}-${pr().number}`}
        accessibilityLabel={`${pr().repo}#${pr().number} ${cleanTitle(pr().title)}`}
        accessibilityState={{ selected: isSel() }}
        onPress={() => props.onSelect(pr().id)}
        hoverStyle={isSel() ? undefined : { backgroundColor: alpha(colors.text, isDark() ? 0.045 : 0.03) }}
        activeStyle={{ backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.085) }}
        focusVisibleStyle={focusRing()}
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
          paddingHorizontal: 12,
          paddingVertical: touch ? 12 : 10,
          marginHorizontal: 8,
          marginVertical: 2,
          borderRadius: 10,
          borderCurve: "continuous",
          opacity: pendingOp() ? 0.72 : 1,
          cursor: "default",
          transitionProperty: "background-color, opacity",
          transitionDuration: reduceMotion() ? 0 : duration.quick,
          ...rowBg(),
        }}
      >
        {/* Crisp 14px bold hollow-ring status icon, or live spinner while merging / updating review on GitHub */}
        <View style={{ marginTop: 2.5, flexShrink: 0 }}>
          <If when={!!pendingOp()} else={<Icon name={statusIcon().icon} size={14} weight={statusIcon().weight} tint={statusIcon().fg} />}>
            <Spinner size={14} tint={merging() ? colors.up : colors.warn} />
          </If>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text
            style={{
              fontSize: touch ? 15 : 13.5,
              lineHeight: touch ? 20 : 18.5,
              fontWeight: (pr().reviewStatus === "approved" && !conflict()) || isSel() ? "600" : "500",
              color: colors.text,
              numberOfLines: 2,
            }}
          >
            {cleanTitle(pr().title)}
          </Text>

          {/* Quiet metadata + uniform 12px exception micro-icons (no clashing solid dots) */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 15 }}>
            <Text
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 11.5,
                lineHeight: 15,
                color: colors.faint,
                fontVariant: ["tabular-nums"],
                numberOfLines: 1,
              }}
            >
              {`#${pr().number} · ${pr().author} · ${agoShort(pr().updatedAt)}`}
            </Text>
            <If when={!!pendingOp() || !!pr().merge || pr().activeTask?.state === "active" || conflict() || pr().risks.perfRegression || pr().risks.apiChange || isStaleRc(pr()) || pushedSince() || starred()}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 15, flexShrink: 0 }}>
                <If when={merging()}>
                  <Text testID={`pr-row-merging-${pr().number}`} style={{ fontSize: 11, fontWeight: "600", color: colors.up }}>
                    {mergeLabel(pr())}
                  </Text>
                </If>
                <If when={pr().merge?.state === "held" && !pendingOp()}>
                  <Text testID={`pr-row-held-${pr().number}`} style={{ fontSize: 11, fontWeight: "600", color: colors.warn }}>
                    {L("Not merged", "未合并")}
                  </Text>
                </If>
                <If when={overriding()}>
                  <Text testID={`pr-row-overriding-${pr().number}`} style={{ fontSize: 11, fontWeight: "600", color: colors.warn }}>
                    {L("Updating…", "更新中…")}
                  </Text>
                </If>
                <If when={!pendingOp() && !pr().merge && pr().activeTask?.state === "active"}>
                  <Spinner size={11} tint={colors.info} />
                </If>
                <If when={pushedSince() && !pendingOp()}>
                  <Text testID={`pr-row-pushed-${pr().number}`} style={{ fontSize: 11, fontWeight: "600", color: colors.info }}>
                    {L("New commits", "有新提交")}
                  </Text>
                </If>
                <If when={conflict() && !merging()}>
                  <Icon name="alert-triangle" size={12} weight={2} tint={colors.warn} />
                </If>
                <If when={pr().risks.perfRegression}>
                  <Icon name="gauge" size={12} weight={2} tint={colors.danger} />
                </If>
                <If when={pr().risks.apiChange}>
                  <Icon name="shield-alert" size={12} weight={2} tint={colors.warn} />
                </If>
                <If when={isStaleRc(pr())}>
                  <Icon name="clock" size={12} weight={2} tint={colors.danger} />
                </If>
                <If when={starred()}>
                  <View testID={`pr-row-star-${pr().number}`}><Icon name="star-filled" size={12} tint={starColor()} /></View>
                </If>
              </View>
            </If>
          </View>
        </View>
      </View>
    );
  };

  const toggleSearch = () => {
    if (searchOpen() && !query()) {
      searchOpen.set(false);
    } else if (searchOpen()) {
      searchRef?.focus();
    } else {
      searchOpen.set(true);
      setTimeout(() => searchRef?.focus(), 20);
    }
  };
  const refreshList = () => void b.onRefresh(true, activeRepo() || undefined);
  const listButtons = () => (
    <>
      <IconButton
        testID="prs-search-toggle"
        icon="search"
        size="sm"
        selected={searchOpen() || !!query()}
        label={L("Search PRs", "搜索 PR")}
        onPress={toggleSearch}
      />
      <If
        when={!!snap().refreshing}
        else={
          <IconButton
            testID="prs-refresh"
            icon="refresh"
            size="sm"
            label={activeRepo()
              ? L(`Refresh ${shortRepoName(activeRepo())}`, `刷新 ${shortRepoName(activeRepo())}`)
              : L("Refresh PRs", "刷新 PR 列表")}
            onPress={refreshList}
          />
        }
      >
        <View
          testID="prs-refresh"
          accessibilityLabel={L("Refreshing pull requests…", "正在刷新 PR…")}
          style={{
            width: touch ? 36 : 28,
            height: touch ? 36 : 28,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Spinner size={14} tint={colors.muted} />
        </View>
      </If>
    </>
  );
  const repoMenu = (align: "start" | "center", trigger: () => JSX.Element) => (
    <Menu
      placement="bottom"
      align={align}
      offset={6}
      margin={8}
      popupStyle={menuBox()}
      popupStartingStyle={menuEnter("bottom")}
      trigger={trigger()}
    >
      <MenuPanel style={{ minWidth: 210 }}>
        <If
          when={reposList().length > 10}
          else={
            <Each of={reposList()} key={(r) => r}>
              {(r) => {
                const n = () => repoPrCount(snap().items, r());
                return (
                  <MenuRow
                    testID={`prs-repo-${r().replace("/", "-")}`}
                    label={shortRepoName(r())}
                    right={n() ? <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(n())}</Text> : undefined}
                    checked={activeRepo() === r()}
                    onSelect={() => pickRepo(r())}
                  />
                );
              }}
            </Each>
          }
        >
          <Scroll
            style={{ maxHeight: 300, marginHorizontal: -4, marginVertical: -4 }}
            contentStyle={{ padding: 4, paddingRight: 10 }}
          >
            <Each of={reposList()} key={(r) => r}>
              {(r) => {
                const n = () => repoPrCount(snap().items, r());
                return (
                  <MenuRow
                    testID={`prs-repo-${r().replace("/", "-")}`}
                    label={shortRepoName(r())}
                    right={n() ? <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{String(n())}</Text> : undefined}
                    checked={activeRepo() === r()}
                    onSelect={() => pickRepo(r())}
                  />
                );
              }}
            </Each>
          </Scroll>
        </If>
      </MenuPanel>
    </Menu>
  );

  if (!props.alone) useBar({
    title: () => (
      <If when={reposList().length > 0} else={<Text style={{ fontSize: 17, fontWeight: "600", color: colors.text }}>Pull Requests</Text>}>
        {repoMenu("center", () => (
          <View
            role="button"
            testID="prs-repo-menu"
            accessibilityLabel={L(`Pull Requests in ${shortRepoName(activeRepo())}, switch repository`, `${shortRepoName(activeRepo())} 的 Pull Requests，切换项目`)}
            activeStyle={{ opacity: 0.6 }}
            style={{ height: 44, maxWidth: 170, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 5 }}
          >
            <Text style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: colors.text, numberOfLines: 1 }}>
              {activeRepo() ? shortRepoName(activeRepo()) : L("Select repo", "选择项目")}
            </Text>
            <Icon name="chevron-down" size={14} weight={2.5} tint={colors.muted} />
          </View>
        ))}
      </If>
    ),
    items: () => [
      { key: "prs-refresh", symbol: "arrow.clockwise", label: L("Refresh PRs", "刷新 PR 列表"), disabled: !!snap().refreshing, onPress: refreshList },
      { key: "prs-search-toggle", symbol: "magnifyingglass", label: L("Search PRs", "搜索 PR"), onPress: toggleSearch },
    ],
    right: () => <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>{listButtons()}</View>,
  });

  const listColumn = () => (
    <View
      testID="prs-list-column"
      style={{
        width: props.wide ? 336 : undefined,
        flex: props.wide ? undefined : 1,
        flexShrink: 0,
        minWidth: 0,
        backgroundColor: colors.background,
        borderRightWidth: props.wide ? 0.5 : 0,
        borderRightColor: colors.line,
      }}
    >
      {/* Compact filter + repo/search toolbar — zero redundant summary noise */}
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        {/* Nex-style Liquid Glass capsule Segmented TabBar (Ready first, remembers last tab) */}
        <Segmented<PrFilter>
          fill
          accessibilityLabel={L("Filter pull requests", "筛选 PR")}
          value={filter()}
          onChange={(v) => pickFilter(v as PrFilter)}
          options={[
            { value: "ready", label: L("Ready", "可合并"), count: counts().ready, testID: "prs-filter-ready" },
            { value: "conflicts", label: L("Conflicts", "冲突"), count: counts().conflicts, testID: "prs-filter-conflicts" },
            { value: "changes", label: L("To fix", "待修改"), count: counts().changes, testID: "prs-filter-changes" },
            { value: "pending", label: L("Review", "待审"), count: counts().pending, testID: "prs-filter-pending" },
          ]}
        />

        {/* Pressed and not merged yet: out of the way of what still needs a press, one tap away */}
        <If when={counts().merging > 0 || filter() === "merging"}>
          <View
            role="button"
            testID="prs-filter-merging"
            accessibilityLabel={L("Pull requests being merged", "正在合并的 PR")}
            accessibilityState={{ selected: filter() === "merging" }}
            onPress={() => pickFilter(filter() === "merging" ? "ready" : "merging")}
            hoverStyle={{ backgroundColor: alpha(colors.text, isDark() ? 0.08 : 0.05) }}
            activeStyle={{ backgroundColor: alpha(colors.text, isDark() ? 0.12 : 0.085) }}
            focusVisibleStyle={focusRing()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              height: touch ? 36 : 28,
              paddingHorizontal: 10,
              borderRadius: 8,
              borderCurve: "continuous",
              cursor: "default",
              backgroundColor: filter() === "merging" ? tints.up : "transparent",
            }}
          >
            <Icon name="git-merge" size={13} weight={2.2} tint={colors.up} />
            <Text style={{ flex: 1, minWidth: 0, fontSize: touch ? 14 : 12.5, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>
              {L("Noop is merging", "Noop 正在合并")}
            </Text>
            <Text style={{ fontSize: 12, color: colors.muted, fontVariant: ["tabular-nums"] }}>{String(counts().merging)}</Text>
          </View>
        </If>

        {/* Single compact row: per-project Dropdown Menu (no cross-repo "All" view) + search & single-repo refresh */}
        <If when={!inBar()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
              <If when={reposList().length > 0}>
                {repoMenu("start", () => (
                  <View
                    role="button"
                    testID="prs-repo-menu"
                    accessibilityLabel={L("Switch repository", "切换项目")}
                    hoverStyle={{ backgroundColor: colors.glassHover }}
                    activeStyle={{ backgroundColor: colors.glassPressed }}
                    focusVisibleStyle={focusRing()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      height: 26,
                      paddingLeft: 8,
                      paddingRight: 7,
                      borderRadius: 7,
                      borderCurve: "continuous",
                      backgroundColor: alpha(colors.text, isDark() ? 0.08 : 0.05),
                      maxWidth: "100%",
                      cursor: "default",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: "600",
                        color: colors.text,
                        numberOfLines: 1,
                      }}
                    >
                      {activeRepo() ? shortRepoName(activeRepo()) : L("Select repo", "选择项目")}
                    </Text>
                    <Icon name="chevron-down" size={12} tint={colors.muted} />
                  </View>
                ))}
              </If>
            </View>
            {listButtons()}
          </View>
        </If>

        {/* On-demand search field (auto-focuses when opened) */}
        <If when={searchOpen() || !!query()}>
          <SearchField
            pill
            autoFocus
            inputRef={(r) => { searchRef = r; }}
            testID="prs-search"
            value={query()}
            onChange={query.set}
            onSubmit={() => {}}
            onClear={() => { query.set(""); searchOpen.set(false); }}
            placeholder={L("Filter by #number, title or author…", "按 #编号、标题或作者筛选…")}
          />
        </If>
      </View>

      <If when={snap().error}>
        <View style={{ marginHorizontal: 14, marginBottom: 8, padding: 10, borderRadius: corner.item, backgroundColor: tints.danger }}>
          <Text style={{ fontSize: 12, color: colors.danger }}>{snap().error}</Text>
        </View>
      </If>

      {/* Virtualized PR List */}
      <List
        testID="prs-list"
        each={filtered()}
        keyExtractor={(pr) => pr.id}
        estimatedItemSize={74}
        fadingEdgeLength={16}
        contentStyle={{ paddingTop: 2, paddingBottom: 24 }}
        style={{ flex: 1 }}
        empty={() => {
          const initialSyncing = () => !!snap().refreshing && repoItems().length === 0 && !query();
          return (
            <View style={{ padding: 36, alignItems: "center", gap: 10 }}>
              <If when={initialSyncing()} else={<Icon name="git-pr" size={24} tint={colors.faint} />}>
                <Spinner size={20} tint={colors.muted} />
              </If>
              <Text style={{ fontSize: 13.5, color: colors.muted, textAlign: "center", lineHeight: 20 }}>
                {initialSyncing()
                  ? activeRepo()
                    ? L(`Fetching PRs for ${shortRepoName(activeRepo())}…`, `正在同步 ${shortRepoName(activeRepo())} 的 PR…`)
                    : L("Fetching open pull requests…", "正在同步 GitHub PR…")
                  : repoItems().length || !!query()
                    ? L("Nothing in this view.", "当前筛选下没有 PR。")
                    : activeRepo()
                      ? L(`No open pull requests in ${shortRepoName(activeRepo())}.`, `${shortRepoName(activeRepo())} 暂无待处理 PR。`)
                      : L("No open pull requests yet. Configure GitHub repositories in Settings.", "暂无待处理 PR。可在全局设置的 GitHub 中管理关联仓库。")}
              </Text>
              <If when={!initialSyncing() && !reposList().length && !!b.onOpenGithubSettings}>
                <Button size="sm" variant="secondary" pill icon="sliders" label={L("GitHub settings…", "前往 GitHub 设置…")} onPress={() => b.onOpenGithubSettings?.()} />
              </If>
            </View>
          );
        }}
      >
        {(item) => prRow(item)}
      </List>
    </View>
  );

  // ---- Editorial Decision Detail pane (Noob-style calm hierarchy)
  const detailPane = (pr: () => PrItem) => {
    const conflict = () => pr().mergeable === "CONFLICTING";
    const on = (action: PrActionKind) => prActionOn(pr(), action);
    const solving = () => on("resolve_conflict");
    const fixing = () => on("fix_review");
    /** A press is on its way, or the review is being changed: the PR's actions wait. */
    const held = () => !!busyOp() || prHeld(b, pr().id);
    const ready = () => isPrReadyToMerge(pr());
    const staleRc = () => isStaleRc(pr());
    const hasRisk = () => hasPrRisk(pr());
    const merging = () => isPrMerging(pr().id);
    const overriding = () => isPrOverriding(pr().id);
    // a kept merge request has its own line under the title: the banner is for what is going on right now
    const pending = () => (merging() && !pr().merge) || overriding();
    const runningOp = () => (snap().ops ?? []).find((o) => o.prId === pr().id && o.state === "running");
    const lastOp = () => (snap().ops ?? []).find((o) => o.prId === pr().id);
    const ci = () => pr().ci;
    const ciLabel = () => {
      const c = ci();
      return c.state === "none" ? L("No CI checks reported", "暂无 CI 检查")
        : c.state === "passed" ? L(`CI passed (${c.passed}/${c.total})`, `CI 全部通过（${c.passed}/${c.total}）`)
          : c.state === "failed" ? L(`CI · ${c.failed} failed, ${c.passed}/${c.total} passed`, `CI · ${c.failed} 项失败，${c.passed}/${c.total} 通过`)
            : L(`CI running · ${c.passed}/${c.total} passed`, `CI 运行中 · ${c.passed}/${c.total} 已通过`);
    };
    const ciTint = () => {
      const s = ci().state;
      return s === "passed" ? colors.up : s === "failed" ? colors.danger : s === "pending" ? colors.pending : colors.faint;
    };
    const verdictCaption = () => {
      const p = pr();
      const round = p.ledger?.round ? L(` · Round ${p.ledger.round}`, ` · 第 ${p.ledger.round} 轮`) : "";
      if (p.reviewSource === "owner") return L("Set by you", "由你改判");
      if (p.reviewSource === "ledger") return L(`Reviewed by Noop${round}`, `Noop 内部评审${round}`);
      if (p.reviewSource === "github") return L(`Reviewed on GitHub${round}`, `GitHub 评审${round}`);
      return L("Awaiting review", "待评审");
    };
    const discussions = (): PrDiscussionItem[] => {
      const list = pr().discussions ?? [];
      if (list.length > 0) {
        return [...list].sort((a, c) => (Date.parse(c.at) || 0) - (Date.parse(a.at) || 0));
      }
      if (pr().latestReview?.body) {
        return [{
          id: "latest-review",
          kind: "review",
          author: pr().latestReview!.author,
          state: pr().latestReview!.state,
          body: pr().latestReview!.body,
          at: pr().latestReview!.at,
        }];
      }
      return [];
    };
    const detailLinkCount = () =>
      (pr().linkedTasks?.length ?? 0) + (pr().privateReports?.length ?? 0) + (pr().decisionId ? 1 : 0);
    const prTaskList = () => {
      const seen = new Set<string>();
      const out: { id: string; title: string; state: string; agent: string }[] = [];
      const push = (t?: { id: string; title: string; state: string; agent: string }) => {
        if (!t || !t.id || seen.has(t.id)) return;
        seen.add(t.id);
        out.push(t);
      };
      push(pr().activeTask);
      for (const t of pr().linkedTasks ?? []) push(t);
      const customId = activeChatTaskId();
      if (customId && !seen.has(customId)) {
        push({ id: customId, title: `${shortRepoName(pr().repo)}#${pr().number}`, state: "active", agent: "lead" });
      }
      return out;
    };
    const chatMessages = (): HubEvent[] => {
      const tid = focusedTaskId();
      const hist = taskHistory();
      const refs = new Set<string>();
      if (tid) refs.add(tid);
      for (const d of hist.id === tid ? hist.decisions : []) refs.add(d);
      if (pr().decisionId) refs.add(pr().decisionId!);
      const byId = new Map<string, HubEvent>();
      const addAll = (list: HubEvent[]) => {
        for (const e of list) {
          if (!e?.id || !e.text?.trim()) continue;
          if (tid) {
            if (!e.ref || !refs.has(e.ref)) continue;
            if (/^hub/i.test(e.from) && e.kind === "system" && !e.thread) continue;
          } else {
            if (e.ref !== pr().id) continue;
          }
          byId.set(e.id, e);
        }
      };
      if (hist.id === tid) addAll(hist.events);
      addAll(b.events?.() ?? []);
      const serverTexts = new Set([...byId.values()].filter((e) => e.from === "owner").map((e) => e.text.trim()));
      for (const loc of localChat()) {
        if (loc.ref !== tid && loc.ref !== pr().id) continue; // sent before the PR had a task: the one made for it takes it over
        if (!serverTexts.has(loc.text.trim())) byId.set(loc.id, loc);
      }
      const said = [...byId.values()].sort((a, c) => (a.ts || "").localeCompare(c.ts || ""));
      // as on the task's own page: with what was asked, and the results no message repeats
      return hist.id === tid && hist.task ? taskConversation(hist.task, said) : said;
    };
    const focusedTask = () => prTaskList().find((t) => t.id === focusedTaskId());
    const waitingFor = computed(() => { clockTick(); return awaitingAnswer(chatMessages(), Date.now()); });
    effect(() => {
      const e = waitingFor();
      if (!e) return;
      const t = setTimeout(() => clockTick.update((n) => n + 1), Math.max(0, Date.parse(e.ts) + ANSWER_MS - Date.now()) + 50);
      cleanup(() => clearTimeout(t));
    });
    const proposal = computed(() => openProposal(chatMessages())?.id);
    // the wait and the answer that takes their place stay above the composer; read further up, the page stays there
    const chatEnd = computed(() => `${chatMessages().at(-1)?.id}:${waitingFor()?.id}:${proposal()}`);
    effect(() => {
      chatEnd();
      // the sizes are still those from before the new message
      if (untracked(detailTab) === "chat" && (Date.now() < endingUntil || detailAt.content - detailAt.offset - detailAt.viewport <= 24)) chatToEnd();
    });
    const nameOf = (from: string) => b.nameOf?.(from) ?? from;
    const discussionBadge = (d: PrDiscussionItem): { label: string; fg: string; bg: string } | null => {
      if (d.state === "APPROVED") return { label: "Approved", fg: colors.up, bg: tints.up };
      if (d.state === "CHANGES_REQUESTED") return { label: "Request Changes", fg: colors.danger, bg: tints.danger };
      if (d.kind === "inline") return { label: d.path ? d.path.split("/").pop()! : L("Inline", "行内评论"), fg: colors.muted, bg: alpha(colors.text, 0.06) };
      if (d.author === pr().author) return { label: L("Author", "作者"), fg: colors.muted, bg: alpha(colors.text, 0.06) };
      return null;
    };
    const diffSubtitle = () =>
      `${pr().headRef} → ${pr().baseRef} · +${pr().additions} −${pr().deletions} · ${pr().changedFiles} ${L("files", "个文件")}`;
    const hasPrivateContent = () =>
      !!pr().ledger || !!pr().ledgerPath || (pr().privateReports?.length ?? 0) > 0;
    // Opaque, the wash mixed into the page: the description's fade ends in exactly this color.
    const cardColor = () => `color-mix(in srgb, ${isDark() ? "#ffffff 5%" : "#000000 3.2%"}, ${colors.background})`;
    const cardElevation = (): ViewStyle => ({ backgroundColor: cardColor(), borderWidth: 0 });
    const descBody = computed(() => descriptionBody(pr().body));
    const cardTitle = (label: string) => (
      <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: "600", color: colors.text, flexShrink: 0 }}>{label}</Text>
    );

    const mergeMethodLabel = (m: PrMergeMethod) =>
      m === "squash" ? L("Squash and merge", "Squash 合并")
        : m === "rebase" ? L("Rebase and merge", "Rebase 合并")
          : L("Create a merge commit", "Merge commit");

    type MoreAction = { id: string; icon: IconName; symbol: string; label: string; disabled?: boolean; run: () => void };
    /** What the menu leads with: taking a merge request back, or merging a PR nobody approved. */
    const mergeActions = (): MoreAction[] => [
      ...(isPrMergeRequested(pr())
        ? [{ id: "pr-cancel-merge-item", icon: "x-circle", symbol: "xmark.circle", label: on("cancel_merge") ? prActionOnLabel("cancel_merge") : L("Cancel merge", "取消合并"), disabled: held() || on("cancel_merge"), run: () => void runAction(pr(), "cancel_merge") } as MoreAction]
        : []),
      ...(!ready() && !conflict() && !pr().isDraft && !merging()
        ? [{
          id: "pr-bypass-merge-item", icon: "git-merge", symbol: "arrow.triangle.merge",
          label: L("Merge without approval…", "跳过评审直接合并…"), disabled: held(), run: () => merge.confirm(pr()),
        } as MoreAction]
        : []),
    ];
    const picksMethod = () => !conflict() && !pr().isDraft && pr().allowedMethods.length > 1;
    const moreActions = (): MoreAction[] => [
      { id: "pr-edit-title-item", icon: "pencil", symbol: "pencil", label: L("Edit title…", "修改标题…"), run: () => openEditTitle(pr()) },
      {
        id: "pr-override-btn", icon: "sliders", symbol: "slider.horizontal.3",
        label: pr().reviewStatus === "approved" ? L("Request changes…", "改为打回…") : L("Approve…", "改为通过…"), disabled: held(), run: () => openOverride(pr()),
      },
      { id: "pr-review-btn", icon: "refresh", symbol: "arrow.clockwise", label: on("review") ? prActionOnLabel("review") : L("Re-review", "重新审查"), disabled: held() || on("review"), run: () => void runAction(pr(), "review") },
      ...(ci().state === "failed" && !conflict()
        ? [{ id: "pr-fix-ci-btn", icon: "alert-triangle", symbol: "exclamationmark.triangle", label: on("fix_ci") ? prActionOnLabel("fix_ci") : L("Fix CI", "修复 CI"), disabled: held() || on("fix_ci"), run: () => void runAction(pr(), "fix_ci") } as MoreAction]
        : []),
    ];
    const openOnGithub = () => void openUrl(pr().url).catch(() => {});
    const star = () => prStarTasks(pr(), (id) => !!b.stars?.has(id));
    const canStar = () => star().tasks.length > 0;
    // it names the task: that is what the list of stars will show
    const starText = () => (canStar() ? `${starLabel(star().on)} · ${star().tasks.map((t) => t.id).join(", ")}` : L("No linked task to star yet", "还没有关联任务，不能加星标"));
    const pressStar = () => { for (const t of star().tasks) void b.stars?.toggle(t); };
    /** The buttons at the wide page's top right: the line under them ends before they start. */
    const toolbarButtons = () => 2 + (b.stars?.ready() ? 1 : 0) + (zoomed() && filtered().length > 1 ? 2 : 0);
    const StarButton = (p: { sm?: boolean }) => (
      <If when={!!b.stars?.ready()}>
        <IconButton testID="pr-star" icon={star().on ? "star-filled" : "star"} size={p.sm ? "sm" : undefined} tone={star().on ? starColor() : undefined} disabled={!canStar()} label={starText()} onPress={pressStar} />
      </If>
    );
    const ActionRow = (p: { a: MoreAction }) => (
      <MenuRow testID={p.a.id} icon={p.a.icon} label={p.a.label} disabled={p.a.disabled} onSelect={() => p.a.run()} />
    );

    const moreMenu = (trigger: () => JSX.Element) => (
      <Menu
        placement="bottom"
        align="end"
        offset={6}
        margin={8}
        popupStyle={menuBox()}
        popupStartingStyle={menuEnter("bottom")}
        trigger={trigger()}
      >
        <MenuPanel style={{ minWidth: 156 }}>
          <Each of={mergeActions()} key={(a) => a.id}>{(a) => <ActionRow a={a()} />}</Each>
          <If when={picksMethod()}>
            <Submenu
              offset={4}
              trigger={
                <View
                  testID="pr-merge-method"
                  hoverStyle={menuRowHover()}
                  activeStyle={menuRowHover()}
                  style={{
                    minHeight: menuRow.height,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: menuRow.gap,
                    paddingHorizontal: menuRow.padX,
                    borderRadius: menuRowCorner,
                    borderCurve: "continuous",
                    cursor: "default",
                  }}
                >
                  <Icon name="git-merge" size={menuRow.icon} tint={colors.muted} />
                  <Text style={{ flex: 1, minWidth: 0, ...menuRow.label, color: colors.text, numberOfLines: 1 }}>{L("Merge method", "合并方式")}</Text>
                  <Text style={{ fontSize: 12, color: colors.muted }}>{mergeMethod()}</Text>
                  <Icon name="chevron" size={12} tint={colors.faint} />
                </View>
              }
              back={
                <View
                  style={{
                    minHeight: menuRow.height,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: menuRow.gap,
                    paddingHorizontal: menuRow.padX,
                    borderRadius: menuRowCorner,
                    borderCurve: "continuous",
                  }}
                >
                  <Icon name="back" size={menuRow.icon} tint={colors.muted} />
                  <Text style={{ ...menuRow.label, color: colors.text }}>{L("Back", "返回")}</Text>
                </View>
              }
            >
              <MenuPanel style={{ minWidth: 180 }}>
                <Each of={pr().allowedMethods} key={(m) => m}>
                  {(m) => (
                    <MenuRow
                      testID={`pr-method-${m()}`}
                      label={mergeMethodLabel(m())}
                      checked={mergeMethod() === m()}
                      onSelect={() => mergeMethod.set(m())}
                    />
                  )}
                </Each>
              </MenuPanel>
            </Submenu>
            <MenuSep />
          </If>
          <Each of={moreActions()} key={(a) => a.id}>{(a) => <ActionRow a={a()} />}</Each>
          <If when={inBar()}>
            <MenuSep />
            <MenuRow
              testID="pr-open-github"
              icon="external-link"
              label={L("Open on GitHub", "在 GitHub 中打开")}
              onSelect={openOnGithub}
            />
          </If>
        </MenuPanel>
      </Menu>
    );

    const moreItems = (): MenuItem[] => {
      const item = (a: MoreAction): MenuItem => ({ label: a.label, symbol: a.symbol, disabled: a.disabled, onSelect: a.run });
      const merges = mergeActions().map(item);
      if (picksMethod()) merges.push({
        label: L("Merge method", "合并方式"), symbol: "arrow.triangle.merge",
        submenu: [...pr().allowedMethods.map((m): MenuItem => ({ label: mergeMethodLabel(m), checked: mergeMethod() === m, onSelect: () => mergeMethod.set(m) }))],
      });
      return [
        ...merges,
        ...(merges.length ? [{ type: "separator" } as const] : []),
        ...moreActions().map(item),
        { type: "separator" },
        { label: L("Open on GitHub", "在 GitHub 中打开"), symbol: "arrow.up.right.square", onSelect: openOnGithub },
      ];
    };
    // The next step stays on the page, in its color: a bar button of the system's takes none.
    useBar({
      items: () => [{ key: "pr-more-btn", symbol: "ellipsis", label: L("More actions", "更多操作"), menu: moreItems() },
        ...(b.stars?.ready() ? [{ key: "pr-star", symbol: star().on ? "star.fill" : "star", label: starText(), disabled: !canStar(), onPress: pressStar }] : [])],
      right: () => <View style={{ flexDirection: "row", alignItems: "center" }}><StarButton />{moreMenu(() => (
        <View role="button" testID="pr-more-btn" accessibilityLabel={L("More actions", "更多操作")} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Icon name="ellipsis" size={20} tint={colors.text} />
        </View>
      ))}</View>,
    });

    const prActionButtons = () => (
      <View testID="pr-action-bar" style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        {/* Primary action adapts strictly to PR state: only Approved PRs get the green Merge primary button */}
        <If when={conflict() && !merging()} else={
          <If when={staleRc() && !merging()} else={
            <If when={ready() || merging()} else={
              <Button
                testID="pr-ask-review-btn"
                size="sm"
                variant="secondary"
                pill
                glass
                label={on("review")
                  ? prActionOnLabel("review")
                  : fixing() ? prActionOnLabel("fix_review")
                  : pr().reviewStatus === "changes_requested"
                    ? L("Re-review", "重新审查")
                    : L("Ask Agent to review", "派 Agent 审查")}
                loading={on("review") || fixing()}
                disabled={held() || on("review") || fixing()}
                onPress={() => void runAction(pr(), "review")}
              />
            }>
              <View
                role="button"
                testID="pr-merge-btn"
                accessibilityLabel={merging() ? L("Merging pull request…", "正在合并 PR…") : L("Merge pull request", "合并 PR")}
                accessibilityState={{ disabled: merging() || held() }}
                onPress={() => !merging() && !held() && merge.confirm(pr())}
                hoverStyle={merging() || held() ? undefined : flatButtonState("success", "hover")}
                activeStyle={merging() || held() ? undefined : { transform: [{ scale: 0.98 }], ...(flatButtonState("success", "press") ?? { opacity: 0.88 }) }}
                focusVisibleStyle={focusRing()}
                style={{
                  minWidth: 92,
                  height: touch ? 34 : 30,
                  paddingHorizontal: 18,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  opacity: merging() || held() ? 0.65 : 1,
                  cursor: "default",
                  ...liquidGlassButton("success", merging() || held()),
                }}
              >
                <If when={merging()}>
                  <Spinner size={12} tint={glassSuccessInk()} />
                </If>
                <Text style={{ fontSize: 13, fontWeight: "600", color: glassSuccessInk(), numberOfLines: 1 }}>
                  {merging() ? mergeLabel(pr()) : L("Merge", "合并")}
                </Text>
              </View>
            </If>
          }>
            <Button
              testID="pr-followup-stale-btn"
              size="sm"
              variant="primary"
              pill
              glass
              label={on("followup_stale") ? prActionOnLabel("followup_stale") : L("Push to Approve", "派 Agent 推进通过")}
              loading={on("followup_stale")}
              disabled={held() || on("followup_stale")}
              onPress={() => void runAction(pr(), "followup_stale")}
            />
          </If>
        }>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              height: touch ? 34 : 30,
              padding: 2,
              overflow: "hidden",
              opacity: held() && !solving() ? 0.5 : 1,
              ...liquidGlassButton(solving() ? "secondary" : "primary", held() && !solving()),
            }}
          >
            <View
              role="button"
              testID="pr-resolve-conflict-btn"
              accessibilityLabel={solving() ? prActionOnLabel("resolve_conflict") : L("Resolve conflicts", "派 Agent 解决冲突")}
              accessibilityState={{ disabled: held() || solving() }}
              onPress={() => !held() && !solving() && void runAction(pr(), "resolve_conflict")}
              onMouseEnter={() => splitHover.set("left")}
              onMouseLeave={() => splitHover.set(null)}
              hoverStyle={solving() ? undefined : { backgroundColor: isDark() ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.14)" }}
              activeStyle={solving() ? undefined : { opacity: 0.82 }}
              focusVisibleStyle={focusRing()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: "100%",
                paddingLeft: 12,
                paddingRight: 9,
                borderRadius: 999,
                borderCurve: "circular",
                cursor: "default",
                transitionProperty: "background-color, opacity",
                transitionDuration: 120,
              }}
            >
              <If when={solving()}>
                <Spinner size={12} tint={colors.muted} />
              </If>
              <Text style={{ fontSize: 12.5, fontWeight: "600", color: solving() ? colors.muted : colors.onAccent, numberOfLines: 1 }}>
                {solving() ? prActionOnLabel("resolve_conflict") : L("Resolve conflicts", "解决冲突")}
              </Text>
            </View>
            <View
              style={{
                width: 0.5,
                height: 13,
                backgroundColor: solving() ? alpha(colors.text, 0.16) : isDark() ? "rgba(13,17,23,0.22)" : "rgba(255,255,255,0.28)",
                opacity: splitHover() ? 0 : 1,
                transitionProperty: "opacity",
                transitionDuration: 120,
              }}
            />
            <Menu
              placement="bottom"
              align="end"
              offset={6}
              margin={8}
              popupStyle={menuBox()}
              popupStartingStyle={menuEnter("bottom")}
              trigger={
                <View
                  role="button"
                  testID="pr-conflict-more"
                  accessibilityLabel={L("More conflict actions", "更多解冲突选项")}
                  onMouseEnter={() => splitHover.set("right")}
                  onMouseLeave={() => splitHover.set(null)}
                  hoverStyle={{ backgroundColor: solving() ? alpha(colors.text, 0.07) : isDark() ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.14)" }}
                  activeStyle={{ opacity: 0.78 }}
                  focusVisibleStyle={focusRing()}
                  style={{
                    height: "100%",
                    paddingLeft: 7,
                    paddingRight: 9,
                    borderRadius: 999,
                    borderCurve: "circular",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "default",
                    transitionProperty: "background-color, opacity",
                    transitionDuration: 120,
                  }}
                >
                  <Icon name="chevron-down" size={12} tint={solving() ? colors.text : colors.onAccent} />
                </View>
              }
            >
              <MenuPanel style={{ minWidth: 164 }}>
                <MenuRow
                  testID="pr-resolve-and-merge-btn"
                  icon="git-merge"
                  label={solving() ? L("Merge once resolved", "解决后合并") : L("Resolve & merge", "解决冲突并合并")}
                  disabled={held() || on("resolve_conflict_and_merge")}
                  onSelect={() => void runAction(pr(), "resolve_conflict_and_merge")}
                />
              </MenuPanel>
            </Menu>
          </View>
        </If>

        <If when={!inBar()}>
          {moreMenu(() => (
            <View
              role="button"
              testID="pr-more-btn"
              accessibilityLabel={L("More actions", "更多操作")}
              hoverStyle={flatButtonState("secondary", "hover")}
              activeStyle={{ transform: [{ scale: 0.96 }], ...flatButtonState("secondary", "press") }}
              focusVisibleStyle={focusRing()}
              style={{
                width: touch ? 34 : 30,
                height: touch ? 34 : 30,
                alignItems: "center",
                justifyContent: "center",
                cursor: "default",
                ...liquidGlassButton("secondary", held()),
              }}
            >
              <Icon name="ellipsis" size={15} tint={colors.text} />
            </View>
          ))}
        </If>
      </View>
    );

    const colMaxWidth = () => (zoomed() ? 1080 : 780);
    const colPadX = () => (zoomed() ? 36 : props.wide ? 24 : 16);
    const prIndex = () => filtered().findIndex((x) => x.id === pr().id);
    const stepPr = (delta: number) => {
      const list = filtered();
      const next = list[prIndex() + delta];
      if (next) props.onSelect(next.id);
    };

    // what is typed here never reaches GitHub as it is
    const reasonHint = () => (overrideTarget() === "approved"
      ? L("Note for the team, not posted on GitHub…", "备注，只给团队看，不发到 GitHub…")
      : L("What to change; an agent words it for the author…", "要改什么，由 Agent 改写后告诉作者…"));
    const titleField = () => (
      <View style={fieldBox()}>
        <BaseInput
          testID="pr-edit-title-input"
          autoFocus={usesFormSheet}
          multiline
          value={editTitleDraft()}
          autoCorrect={false}
          class="placeholder:text-faint"
          onChange={({ value }) => editTitleDraft.set(value)}
          onSubmit={() => void submitEditTitle(pr())}
          placeholder={L("Pull request title…", "输入 PR 标题…")}
          style={{
            minHeight: 54,
            maxHeight: 120,
            paddingHorizontal: 0,
            paddingVertical: 0,
            borderWidth: 0,
            backgroundColor: "transparent",
            color: colors.text,
            fontSize: usesFormSheet ? 16 : 13.5,
            lineHeight: usesFormSheet ? 22 : 20,
          }}
        />
      </View>
    );
    const overrideFields = () => (
      <>
        <If when={!usesFormSheet} else={
          <Segmented fill accessibilityLabel={L("Review", "评审")} value={overrideTarget()} onChange={(v) => overrideTarget.set(v)}
            options={[{ value: "changes_requested", label: "Request Changes", testID: "pr-override-rc" }, { value: "approved", label: "Approved", testID: "pr-override-approved" }] as const} />
        }>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              grow
              pill
              glass
              variant={overrideTarget() === "changes_requested" ? "danger" : "secondary"}
              label="Request Changes"
              onPress={() => overrideTarget.set("changes_requested")}
            />
            <Button
              grow
              pill
              glass
              variant={overrideTarget() === "approved" ? "success" : "secondary"}
              label="Approved"
              onPress={() => overrideTarget.set("approved")}
            />
          </View>
        </If>
        <If when={overrideTarget() === "changes_requested" && !!pr().ownerAccepted}>
          <View testID="pr-override-accepted" style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ paddingTop: usesFormSheet ? 3 : 2 }}><Icon name="alert-triangle" size={14} weight={2} tint={colors.warn} /></View>
            <Text style={{ flex: 1, fontSize: usesFormSheet ? 14 : 13, lineHeight: usesFormSheet ? 20 : 18, color: colors.text }}>
              {L(`This commit was approved on your answer to ${pr().ownerAccepted?.id}. Nothing was pushed since.`, `这个提交已按你在 ${pr().ownerAccepted?.id} 的回答通过，之后没有新提交。`)}
            </Text>
          </View>
        </If>
        <If when={usesFormSheet} else={
          <Input
            inputRef={(r) => { overrideReasonRef = r; }}
            testID="pr-override-reason"
            value={overrideReason()}
            onChange={overrideReason.set}
            placeholder={reasonHint()}
          />
        }>
          <BaseInput
            ref={(r) => { overrideReasonRef = r; }}
            testID="pr-override-reason"
            value={overrideReason()}
            onChange={({ value }) => overrideReason.set(value)}
            placeholder={reasonHint()}
            accessibilityLabel={reasonHint()}
            autoComplete="off"
            autoCorrect={false}
            class={fieldHint}
            style={{ ...fieldBox(), minHeight: 48, borderWidth: 0, color: colors.text, fontSize: 16, lineHeight: 22 }}
          />
        </If>
        <If when={reasonMissing()}>
          <Text testID="pr-override-no-reason" accessibilityLiveRegion="polite" style={{ fontSize: usesFormSheet ? 14 : 13, lineHeight: usesFormSheet ? 20 : 18, color: colors.warn }}>
            {overrideDispatch()
              ? L("No reason yet. One sentence is enough, or the agent has to ask you. Press again to go on without it.", "还没写原因。写一句就行，否则 Agent 还得回来问你。不想写就再点一次。")
              : L("No reason yet, so the author will not know what to change. Press again to go on without it.", "还没写原因，作者会不知道要改什么。不想写就再点一次。")}
          </Text>
        </If>
        <If when={overrideTarget() === "changes_requested"}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <Text style={{ flex: 1, fontSize: usesFormSheet ? 16 : 13, color: usesFormSheet ? colors.text : colors.muted }}>
              {L("Also ask an agent to fix this", "同时派 Agent 按此原因跟进修改")}
            </Text>
            <Switch
              checked={overrideDispatch()}
              onChange={overrideDispatch.set}
              label={L("Dispatch agent to fix", "同时派 Agent 跟进修改")}
            />
          </View>
        </If>
      </>
    );
    const sheets = () => (
      <>
        <FormSheet
          full
          testID="pr-edit-title-dialog"
          open={editTitleOpen()}
          onClose={() => editTitleOpen.set(false)}
          closeLabel={L("Close", "关闭")}
          closeTestID="pr-edit-title-cancel"
          title={L("Edit title", "修改标题")}
          note={feedback()?.tone === "danger" ? feedback()!.text : undefined}
          action={{
            testID: "pr-edit-title-save",
            label: L("Save", "保存"),
            loading: busyOp() === "title",
            disabled: !editTitleDraft().trim() || !!busyOp(),
            onPress: () => void submitEditTitle(pr()),
          }}
        >
          {titleField()}
        </FormSheet>
        <FormSheet
          testID="pr-override-dialog"
          open={overrideOpen()}
          onClose={() => overrideOpen.set(false)}
          closeLabel={L("Close", "关闭")}
          closeTestID="pr-override-cancel"
          title={L("Override review", "改判评审状态")}
          action={{
            testID: "pr-override-confirm",
            label: reasonMissing() ? L("Skip", "不写") : L("Apply", "确认"),
            tone: overrideTarget() === "approved" ? "success" : undefined,
            disabled: held(),
            onPress: () => void submitOverride(pr()),
          }}
        >
          {overrideFields()}
        </FormSheet>
      </>
    );

    return (
      // Ends above the keyboard, as the channel does: else iOS moves the whole page up to clear the composer, and the title,
      // the tabs and the first messages go behind the bar, where no scrolling brings them back.
      <View style={{ flex: 1, minWidth: 0, backgroundColor: colors.background, paddingBottom: keyboardFrame().height }}>
      <View testID="prs-detail" style={{ flex: 1, minWidth: 0, overflow: "hidden", backgroundColor: colors.background }}>
        {/* Pinned Sticky Top Header: Author/Meta + PR Title + Status + Compact Tabs */}
        <View
          testID="pr-sticky-header"
          style={{
            position: "relative",
            borderBottomWidth: 0.5,
            borderBottomColor: colors.line,
            backgroundColor: colors.background,
            paddingHorizontal: colPadX(),
            paddingTop: props.wide ? 13 : 10,
            paddingBottom: 12,
          }}
        >
          {/* Fixed top-right toolbar anchored to prs-detail's top-right edge so Zoom button never shifts under the cursor */}
          <If when={props.wide}>
            <View
              style={{
                position: "absolute",
                top: 13,
                right: 20,
                zIndex: 2,
                flexDirection: "row",
                alignItems: "center",
                gap: 2,
              }}
            >
              <If when={zoomed() && filtered().length > 1}>
                <IconButton
                  testID="pr-zoom-prev"
                  icon="chevron-up"
                  size="sm"
                  disabled={prIndex() <= 0}
                  label={L("Previous PR", "上一条 PR")}
                  onPress={() => stepPr(-1)}
                />
                <IconButton
                  testID="pr-zoom-next"
                  icon="chevron-down"
                  size="sm"
                  disabled={prIndex() < 0 || prIndex() >= filtered().length - 1}
                  label={L("Next PR", "下一条 PR")}
                  onPress={() => stepPr(1)}
                />
              </If>
              <StarButton sm />
              <IconButton
                testID="pr-open-github"
                icon="external-link"
                size="sm"
                label={L("Open on GitHub", "在 GitHub 中打开")}
                onPress={openOnGithub}
              />
              <IconButton
                testID="pr-detail-zoom"
                icon={zoomed() ? "minimize" : "maximize"}
                size="sm"
                selected={zoomed()}
                pop={false}
                label={zoomed() ? L("Restore split view", "还原分栏") : L("Expand detail", "放大阅读")}
                onPress={() => detailZoomed.set(!detailZoomed())}
              />
            </View>
          </If>
          <View
            style={{
              maxWidth: colMaxWidth(),
              width: "100%",
              alignSelf: "center",
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, minHeight: props.wide ? controlMetrics(true).height : undefined, paddingRight: props.wide ? toolbarButtons() * (controlMetrics(true).height + 2) + 10 : 0 }}>
              <GithubAvatar login={pr().author} avatarUrl={pr().authorAvatar} size={18} />
              <Text style={{ fontSize: 13, fontWeight: "500", color: colors.muted, flexShrink: 0 }}>{pr().author}</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>·</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 1, minWidth: 0, numberOfLines: 1 }}>{inBar() ? pr().repo : `${pr().repo} #${pr().number}`}</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>·</Text>
              <Text style={{ fontSize: 13, color: colors.faint, flexShrink: 0 }}>{agoPhrase(pr().updatedAt)}</Text>
              <If when={!props.wide && !inBar()}>
                <View style={{ marginLeft: "auto", flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 2 }}>
                  <StarButton sm />
                  <IconButton testID="pr-open-github" icon="external-link" size="sm" label={L("Open on GitHub", "在 GitHub 中打开")} onPress={openOnGithub} />
                </View>
              </If>
            </View>

            <Text
              testID="pr-detail-title"
              role="header"
              style={{
                fontSize: touch ? 20 : 22,
                lineHeight: touch ? 26 : 29,
                fontWeight: "700",
                letterSpacing: -0.4,
                color: colors.text,
                userSelect: "text",
                numberOfLines: 2,
              }}
            >
              {cleanTitle(pr().title)}
            </Text>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                <PrVerdictPill pr={pr()} />
                <If when={conflict()}>
                  <Badge label={L("Merge conflict", "存在代码冲突")} variant="warn" pill />
                </If>
                <If when={pr().reviewStale}>
                  <Badge label={L("New commits since review", "评审后有新提交")} variant="warn" pill />
                </If>
                <If when={pr().labelUnverified}>
                  <Badge label={L("Unverified label", "未验证标签")} variant="warn" pill />
                </If>
                <Text style={{ fontSize: 12.5, color: colors.faint }}>{verdictCaption()}</Text>
              </View>
              {prActionButtons()}
            </View>

            <If when={!!pr().merge}>
              <View testID="pr-merge-note" style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <Icon
                  name={pr().merge?.state === "held" ? "alert-triangle" : "git-merge"}
                  size={13}
                  weight={2}
                  tint={pr().merge?.state === "held" ? colors.warn : colors.up}
                />
                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: colors.muted }}>
                  {`${pr().merge?.note ?? ""}${pr().merge?.taskId ? ` · ${pr().merge?.taskId}` : ""}`}
                </Text>
              </View>
            </If>

            <View style={{ marginTop: 2 }}>
              <Segmented<"overview" | "chat" | "details">
                fill
                accessibilityLabel={L("PR detail sections", "PR 详情分区")}
                value={detailTab()}
                onChange={(v) => detailTab.set(v as "overview" | "chat" | "details")}
                options={[
                  { value: "overview", label: L("Overview", "详情"), count: discussions().length || undefined, testID: "pr-tab-overview" },
                  { value: "chat", label: L("Chat", "会话"), count: chatMessages().length || undefined, testID: "pr-tab-chat" },
                  { value: "details", label: L("Links", "关联"), count: detailLinkCount() || undefined, testID: "pr-tab-details" },
                ]}
              />
            </View>
          </View>
        </View>

        {/* No fading edges: the header's hairline ends the top, and the scrim under the composer the bottom. */}
        <Scroll
          testID="pr-detail-scroll"
          ref={(r) => { detailScroll = r; detailAt.offset = 0; endingUntil = 0; }}
          onLayout={({ bounds }) => { detailAt.viewport = bounds.size.height; }}
          onScroll={(ev) => { detailAt.offset = ev.offset.y; }}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1, minWidth: 0 }}
        >
          <View
            onLayout={({ bounds }) => { detailAt.content = bounds.size.height; }}
            style={{
              width: "100%",
              // the padding is inside here, and outside the header's and the composer's column: the three share their edges
              maxWidth: colMaxWidth() + 2 * colPadX(),
              alignSelf: "center",
              minWidth: 0,
              overflow: "hidden",
              paddingHorizontal: colPadX(),
              paddingTop: 16,
              paddingBottom: composerHeight() + 26,
              gap: 16,
            }}
          >

          {/* 2. Exception-only Risk Callout (borderless soft tonal fill, silent when clean!) */}
          <If when={hasRisk()}>
            <View
              testID="pr-risk-banner"
              style={{
                gap: 8,
                paddingVertical: 11,
                paddingHorizontal: 14,
                borderRadius: 12,
                borderCurve: "continuous",
                borderWidth: 0,
                backgroundColor: pr().risks.perfRegression ? tints.danger : tints.warn,
              }}
            >
              <If when={pr().risks.apiChange}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <View style={{ marginTop: 2 }}><Icon name="shield-alert" size={15} tint={colors.warn} /></View>
                  <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.text }}>
                    {cleanProse(pr().risks.apiSummary || L("Changes the public API: confirm it is needed before merging.", "有公开 API 变更，合并前请确认是否必要。"))}
                  </Text>
                </View>
              </If>
              <If when={pr().risks.perfRegression}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <View style={{ marginTop: 2 }}><Icon name="gauge" size={15} tint={colors.danger} /></View>
                  <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 20, color: colors.text }}>
                    {cleanProse(pr().risks.perfSummary || L("The review found a slower or unmeasured path.", "评审发现有变慢或没有实测的路径。"))}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* Active Agent Task compact single-line pill (no extra dot or secondary metadata) */}
          <If when={!!pr().activeTask}>
            <View
              role="button"
              onPress={() => b.onOpenTask(pr().activeTask!.id)}
              hoverStyle={{ opacity: 0.92 }}
              focusVisibleStyle={focusRing()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 12,
                borderCurve: "continuous",
                backgroundColor: tints.info,
                cursor: "default",
              }}
            >
              <Text style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: "500", color: colors.text, numberOfLines: 1 }}>
                {pr().activeTask!.title}
              </Text>
              <Text testID="pr-active-task-id" style={{ fontSize: 12, fontWeight: "500", color: colors.info, fontFamily: mono }}>{pr().activeTask!.id}</Text>
              <Icon name="chevron" size={14} tint={colors.info} />
            </View>
          </If>

          {/* TAB 1 (GitHub-style Conversation): Internal Review on top, then the ~1-page collapsible PR Description and Reviews */}
          <If when={detailTab() === "overview"}>
            <View testID="pr-overview-pane" style={{ width: "100%", minWidth: 0, gap: 16 }}>
              {/* Private Internal Review Conclusion — calm tonal card, zero AI-style left accent bars; absent until there is one */}
              <If when={!!pr().ledger}>
                <View
                  style={{
                    borderRadius: 12,
                    borderCurve: "continuous",
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    gap: 8,
                    backgroundColor: pr().ledger?.verdict === "approve"
                      ? tints.up
                      : pr().ledger?.verdict === "changes_requested"
                        ? tints.danger
                        : isDark() ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.032)",
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {cardTitle(L("Internal review", "内部评审"))}
                    <If when={(pr().ledgerRounds?.length ?? 0) > 1}>
                      <View
                        role="button"
                        onPress={() => roundsExpanded.set(!roundsExpanded())}
                        focusVisibleStyle={focusRing()}
                        style={{ marginLeft: "auto", cursor: "default" }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accent }}>
                          {roundsExpanded()
                            ? L("Hide earlier", "收起历史")
                            : L(`${pr().ledgerRounds!.length - 1} earlier`, `前 ${pr().ledgerRounds!.length - 1} 轮`)}
                        </Text>
                      </View>
                    </If>
                  </View>

                  <PrMarkdown testID="pr-ledger-summary" text={reportText(cleanProse(pr().ledger!.summary))} compact chat />

                  <If when={roundsExpanded() && (pr().ledgerRounds?.length ?? 0) > 1}>
                    <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 0.5, borderTopColor: colors.line }}>
                      <Each of={pr().ledgerRounds!.slice(1)} key={(r, i) => `${r.date}-${r.headSha ?? i}`}>
                        {(r) => (
                          <View style={{ gap: 2 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: "500", color: colors.faint }}>
                              {`${r().date}${r().round ? ` · Round ${r().round}` : ""}`}
                            </Text>
                            <Text style={{ fontSize: 13, lineHeight: 19, color: colors.muted }}>{cleanProse(r().summary)}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              </If>

              {/* PR Description card: shows ~1 page (~320pt) of real Markdown by default, expandable inline when longer */}
              <View
                testID="pr-description-pane"
                ref={(r) => { descCard = r; }}
                style={{
                  width: "100%",
                  minWidth: 0,
                  borderRadius: 12,
                  borderCurve: "continuous",
                  overflow: "hidden",
                  ...cardElevation(),
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                    paddingHorizontal: 14,
                    paddingTop: 12,
                    paddingBottom: 8,
                  }}
                >
                  {cardTitle(L("Description", "描述"))}
                  <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 11.5, lineHeight: 18, color: colors.faint, fontFamily: mono, numberOfLines: 1 }}>
                    {diffSubtitle()}
                  </Text>
                </View>

                <View
                  style={{
                    width: "100%",
                    minWidth: 0,
                    paddingHorizontal: 14,
                    paddingBottom: descLong() ? 0 : 14,
                    ...(!descExpanded() && (descLong() || !descHeight()) ? { maxHeight: DESC_PREVIEW, overflow: "hidden" } : {}),
                  }}
                >
                  <View
                    style={{ width: "100%", minWidth: 0, flexShrink: 0 }}
                    onLayout={({ bounds }) => {
                      if (bounds.size.height > 0) descHeight.set(Math.round(bounds.size.height));
                    }}
                  >
                    <If when={descBody().length > 0} else={
                      <If when={!pr().detailFetchedAt} else={
                        <Text style={{ fontSize: 13.5, lineHeight: 21, color: colors.muted }}>
                          {L("No description provided.", "未填写描述。")}
                        </Text>
                      }>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
                          <Spinner size={13} tint={colors.faint} />
                          <Text style={{ fontSize: 13.5, color: colors.muted }}>{L("Loading…", "加载中…")}</Text>
                        </View>
                      </If>
                    }>
                      <PrMarkdown testID="pr-desc-text" text={descBody()} />
                    </If>
                  </View>
                  {/* The preview's last lines fade into the card, and the button under them sits on the same surface */}
                  <If when={descLong() && !descExpanded()}>
                    <View
                      testID="pr-desc-fade"
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: DESC_FADE,
                        pointerEvents: "none",
                        backgroundImage: `linear-gradient(to bottom, ${alpha(cardColor(), 0)}, ${cardColor()} 84%)`,
                      }}
                    />
                  </If>
                </View>

                <If when={descLong()}>
                  <View
                    role="button"
                    testID="pr-desc-toggle"
                    accessibilityLabel={descExpanded() ? L("Collapse description", "收起描述") : L("Expand description", "展开全文")}
                    accessibilityState={{ expanded: descExpanded() }}
                    onPress={toggleDescription}
                    onMouseEnter={() => descHover.set(true)}
                    onMouseLeave={() => descHover.set(false)}
                    activeStyle={{ opacity: 0.7 }}
                    focusVisibleStyle={focusRing()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                      height: touch ? 44 : 38,
                      cursor: "default",
                    }}
                  >
                    <Text style={{ fontSize: 12.5, lineHeight: 18, fontWeight: "500", color: descHover() ? colors.text : colors.muted }}>
                      {descExpanded() ? L("Show less", "收起") : L("Show more", "展开全文")}
                    </Text>
                    <Icon name={descExpanded() ? "chevron-up" : "chevron-down"} size={14} tint={descHover() ? colors.text : colors.muted} />
                  </View>
                </If>
              </View>

              {/* GitHub Reviews, Comments & Inline Replies — EACH reply in its own separate card, newest first, with GitHub avatar & TextView Markdown */}
              <View testID="pr-discussions" style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  {cardTitle(L("Reviews", "评审"))}
                  <If when={!pr().detailFetchedAt && discussions().length === 0}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Spinner size={11} tint={colors.faint} />
                      <Text style={{ fontSize: 11.5, color: colors.faint }}>{L("Loading replies…", "加载回复中…")}</Text>
                    </View>
                  </If>
                </View>

                <If when={discussions().length > 0} else={
                  <If when={!!pr().detailFetchedAt}>
                    <Text style={{ fontSize: 13.5, color: colors.muted, lineHeight: 20 }}>
                      {L("No review comments or replies on GitHub yet.", "GitHub 上暂无评审意见或讨论回复。")}
                    </Text>
                  </If>
                }>
                  <View style={{ gap: 12 }}>
                    <Each of={discussions()} key={(d) => d.id}>
                      {(d) => {
                        const badge = () => discussionBadge(d());
                        const kindLabel = () =>
                          d().kind === "inline" ? L("Inline comment", "行内评论")
                            : d().kind === "review" ? L("Review", "评审")
                              : L("Comment", "评论");
                        return (
                          <View
                            testID={`pr-discussion-${d().id}`}
                            style={{
                              borderRadius: 12,
                              borderCurve: "continuous",
                              paddingHorizontal: 14,
                              paddingVertical: 12,
                              gap: 10,
                              ...cardElevation(),
                            }}
                          >
                            {/* Distinct author row with circular GitHub avatar, role/verdict pill, and timestamp */}
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                              <GithubAvatar login={d().author} avatarUrl={d().avatarUrl} size={28} />
                              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <Text style={{ fontSize: 13.5, fontWeight: "600", color: colors.text }}>{d().author}</Text>
                                  <If when={badge()}>
                                    {(bg) => (
                                      <View style={{ paddingHorizontal: 7, paddingVertical: 1.5, borderRadius: 999, backgroundColor: bg().bg }}>
                                        <Text style={{ fontSize: 11, fontWeight: "500", color: bg().fg, fontFamily: d().kind === "inline" ? mono : undefined }}>
                                          {bg().label}
                                        </Text>
                                      </View>
                                    )}
                                  </If>
                                </View>
                                <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>
                                  {`${kindLabel()} · ${agoPhrase(d().at)}`}
                                </Text>
                              </View>
                            </View>

                            {/* Markdown-rendered reply body via native TextView */}
                            <If when={d().body.trim().length > 0}>
                              <PrMarkdown text={d().body.trim()} compact />
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </View>
            </View>
          </If>

          {/* TAB 3: Live Embedded Task Conversation (Chat directly with the Agent on this PR) */}
          <If when={detailTab() === "chat"}>
            <View testID="pr-chat-pane" style={{ width: "100%", minWidth: 0, gap: 14 }}>
              <If when={prTaskList().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Each of={prTaskList()} key={(t) => t.id}>
                    {(t) => {
                      const active = () => focusedTaskId() === t().id;
                      return (
                        <View
                          role="button"
                          testID={`pr-chat-task-${t().id}`}
                          onPress={() => activeChatTaskId.set(t().id)}
                          hoverStyle={{ opacity: 0.85 }}
                          focusVisibleStyle={focusRing()}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: 999,
                            backgroundColor: active() ? alpha(colors.text, isDark() ? 0.14 : 0.09) : alpha(colors.text, isDark() ? 0.05 : 0.035),
                            cursor: "default",
                          }}
                        >
                          <If when={t().state === "active"}>
                            <Spinner size={10} tint={colors.info} />
                          </If>
                          <Text style={{ fontSize: 12, fontWeight: active() ? "600" : "500", fontFamily: mono, color: active() ? colors.text : colors.muted }}>
                            {t().id}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={!!focusedTaskId()}>
                    <View
                      role="button"
                      testID="pr-chat-open-task"
                      onPress={() => b.onOpenTask(focusedTaskId())}
                      hoverStyle={{ opacity: 0.8 }}
                      focusVisibleStyle={focusRing()}
                      style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 6, cursor: "default" }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: "500", color: colors.accent }}>
                        {L("Open task", "完整任务页")}
                      </Text>
                      <Icon name="chevron" size={12} tint={colors.accent} />
                    </View>
                  </If>
                </View>
              </If>

              <If when={focusedTask()}>
                {(t) => <Text testID="pr-chat-task-title" style={{ fontSize: 13.5, lineHeight: 20, fontWeight: "600", color: colors.text, userSelect: "text" }}>{t().title}</Text>}
              </If>

              <If when={taskHistory().loading && chatMessages().length === 0}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12 }}>
                  <Spinner size={13} tint={colors.faint} />
                  <Text style={{ fontSize: 13.5, color: colors.muted }}>{L("Loading task conversation…", "正在加载任务会话…")}</Text>
                </View>
              </If>

              <If when={!taskHistory().loading && chatMessages().length === 0}>
                <View style={{ paddingVertical: 20, gap: 6 }}>
                  <Text style={{ fontSize: 14, color: colors.muted, lineHeight: 22 }}>
                    {focusedTaskId()
                      ? L(`Nothing said in ${focusedTaskId()} yet. Ask below and the answer comes here.`, `${focusedTaskId()} 还没有对话。在下面问它，会直接在这里回复。`)
                      : L(`Ask about ${shortRepoName(pr().repo)}#${pr().number} and the answer comes here. Say what to change and the work starts.`, `在下面问 ${shortRepoName(pr().repo)}#${pr().number} 的任何问题，会直接在这里回复；说清要改什么，就开始处理。`)}
                  </Text>
                </View>
              </If>

              <If when={chatMessages().length > 0}>
                <View style={{ gap: 12 }}>
                  <Each of={chatMessages()} key={(m) => m.id}>
                    {(m) => {
                      const isOwner = () => m().from === "owner";
                      return (
                        <If
                          when={isOwner()}
                          else={
                            <View style={{ gap: 4, paddingVertical: 2 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Text style={{ fontSize: 12.5, fontWeight: "600", color: colors.text }}>{nameOf(m().from)}</Text>
                                <Text style={{ fontSize: 11.5, color: colors.faint, fontVariant: ["tabular-nums"] }}>{agoPhrase(m().ts)}</Text>
                              </View>
                              <PrMarkdown text={reportText(m().text, { title: focusedTask()?.title })} compact chat />
                              <ChatFiles files={m().attachments ?? []} bridge={b} />
                              <If when={proposal() === m().id}>
                                <View style={{ alignSelf: "flex-start", marginTop: 4 }}>
                                  <Button testID="pr-act" size="sm" variant="secondary" label={L("Do this", "按这个执行")} onPress={() => { setDraft(pr().id, m().proposal!); acting.set(true); composerInput?.focus(); }} />
                                </View>
                              </If>
                            </View>
                          }
                        >
                          <View style={{ alignItems: "flex-end", gap: 3 }}>
                            <View
                              style={{
                                maxWidth: "85%",
                                paddingHorizontal: 14,
                                paddingVertical: 9,
                                borderRadius: 16,
                                borderCurve: "continuous",
                                backgroundColor: isDark() ? "rgba(255,255,255,0.10)" : "rgba(15,23,42,0.065)",
                              }}
                            >
                              <Text style={{ fontSize: 13.5, lineHeight: 20, color: colors.text, userSelect: "text" }}>
                                {m().text.trim()}
                              </Text>
                            </View>
                            <ChatFiles files={m().attachments ?? []} bridge={b} />
                            <Text style={{ fontSize: 11, color: colors.faint, paddingRight: 4, fontVariant: ["tabular-nums"] }}>
                              {agoPhrase(m().ts)}
                            </Text>
                          </View>
                        </If>
                      );
                    }}
                  </Each>
                </View>
              </If>

              <If when={waitingFor()}>
                <View testID="pr-thinking" style={{ gap: 4, paddingVertical: 2 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: "600", color: colors.text }}>{nameOf("hub")}</Text>
                  <Waiting since={waitingFor()?.ts ?? ""} />
                </View>
              </If>

              <If when={pr().activeTask?.state === "active" && pr().activeTask?.step}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}>
                  <Spinner size={12} tint={colors.info} />
                  <Text style={{ flex: 1, fontSize: 12.5, color: colors.muted, numberOfLines: 1 }}>
                    {pr().activeTask!.step}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* TAB 4: Linked Tasks, Private Reports, CI Checks & Timeline */}
          <If when={detailTab() === "details"}>
            <View testID="pr-details-pane" style={{ width: "100%", minWidth: 0, gap: 16 }}>
              <View style={{ gap: 8 }}>
                <View style={{ borderRadius: 14, borderCurve: "continuous", overflow: "hidden", ...cardElevation() }}>
                  <EvidenceRow
                    first
                    icon={pr().isDraft ? "git-pr-draft" : "git-pr"}
                    iconTint={pr().isDraft ? colors.faint : pr().reviewStatus === "approved" ? colors.up : colors.info}
                    title={`PR #${pr().number}`}
                    subtitle={diffSubtitle()}
                    trailing={pr().repo}
                    onPress={openOnGithub}
                  />
                  <Each of={pr().linkedTasks ?? []} key={(t) => t.id}>
                    {(t) => (
                      <EvidenceRow
                        testID={`pr-linked-task-${t().id}`}
                        icon="layers"
                        iconTint={t().state === "active" ? colors.info : colors.muted}
                        title={t().title}
                        subtitle={t().summary ? cleanProse(t().summary!) : `${t().agent} · ${t().state}`}
                        trailing={t().id}
                        onPress={() => b.onOpenTask(t().id)}
                      />
                    )}
                  </Each>
                  <Each of={pr().privateReports ?? []} key={(r) => r.path}>
                    {(r) => (
                      <EvidenceRow
                        testID={`pr-private-report-${r().name}`}
                        icon="document"
                        title={r().name}
                        subtitle={r().subtitle?.startsWith("reviews/") ? L("Private internal review notes", "Noop 私有内部评审记录") : r().subtitle}
                        onPress={() => openPrivateReport(r())}
                      />
                    )}
                  </Each>
                  <If when={!!pr().decisionId}>
                    <EvidenceRow
                      icon="message-square"
                      iconTint={colors.warn}
                      title={L("Open decision card", "关联待拍板决策卡")}
                      trailing={pr().decisionId}
                      onPress={() => b.onOpenDecision(pr().decisionId!)}
                    />
                  </If>
                  <EvidenceRow
                    testID="pr-ci-toggle"
                    icon={ci().state === "passed" ? "check-circle" : ci().state === "failed" ? "x-circle" : "clock"}
                    iconTint={ciTint()}
                    title={ciLabel()}
                    trailing={ci().checks.length ? (ciExpanded() ? L("Hide", "收起") : L("Details", "展开")) : undefined}
                    chevron={false}
                    onPress={ci().checks.length ? () => ciExpanded.set(!ciExpanded()) : undefined}
                  />
                  <If when={ciExpanded() && ci().checks.length > 0}>
                    <View style={{ paddingHorizontal: 16, paddingBottom: 12, paddingTop: 6, gap: 6, backgroundColor: colors.inset, borderTopWidth: 0.5, borderTopColor: colors.line }}>
                      <Each of={ci().checks} key={(c, i) => `${c.name}-${i}`}>
                        {(c) => (
                          <View
                            role={c().url ? "button" : undefined}
                            onPress={c().url ? () => void openUrl(c().url!).catch(() => {}) : undefined}
                            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2, cursor: "default" }}
                          >
                            <Icon
                              name={c().status === "passed" ? "check" : c().status === "failed" ? "close" : "clock"}
                              size={12}
                              tint={c().status === "passed" ? colors.up : c().status === "failed" ? colors.danger : colors.pending}
                            />
                            <Text style={{ flex: 1, fontSize: 12.5, color: c().status === "failed" ? colors.text : colors.muted, numberOfLines: 1 }}>{c().name}</Text>
                            <Text style={{ fontSize: 11.5, color: colors.faint }}>{c().status}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                <If when={hasPrivateContent()}>
                  <Text style={{ fontSize: 12, color: colors.faint, paddingHorizontal: 4 }}>
                    {L("Internal review notes stay private in Noop and are never posted to GitHub.", "内部 Review 报告仅在 Noop 内可见，不会对外发布到 GitHub。")}
                  </Text>
                </If>
              </View>

              {/* Concise Timeline ("How we got here" / "经过") */}
              <If when={(pr().story?.length ?? 0) > 0}>
                <View style={{ gap: 10, paddingTop: 4 }}>
                  <Text role="header" style={{ fontSize: 13.5, fontWeight: "600", color: colors.text }}>
                    {L("How we got here", "经过")}
                  </Text>
                  <View style={{ gap: 10 }}>
                    <Each of={pr().story!} key={(s, i) => `${s.at}-${s.taskId ?? i}`}>
                      {(s) => (
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
                          <Text style={{ width: 50, fontSize: 12, lineHeight: 20, color: colors.faint, fontVariant: ["tabular-nums"] }}>
                            {s().at.length > 10 ? agoShort(s().at) : s().at}
                          </Text>
                          <View style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1.5, borderColor: s().kind === "override" ? colors.warn : colors.faint, marginTop: 7, flexShrink: 0 }} />
                          <Text style={{ flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 20, color: colors.muted }}>
                            {cleanProse(s().text)}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>
          </If>

          {/* Live feedback banner */}
          <If when={pending() || feedback() || runningOp() || (lastOp()?.state === "error")}>
            <View
              style={{
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: !pending() && (feedback()?.tone === "danger" || lastOp()?.state === "error") ? tints.danger : feedback()?.tone === "success" ? tints.up : tints.info,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <If when={pending() || !!runningOp()}><Spinner size={13} tint={merging() ? colors.up : overriding() ? colors.warn : colors.info} /></If>
              <Text style={{ flex: 1, fontSize: 13, color: !pending() && (feedback()?.tone === "danger" || lastOp()?.state === "error") ? colors.danger : feedback()?.tone === "success" ? colors.up : colors.text }}>
                {merging() && pending()
                  ? (runningOp()?.message ?? L("Merging on GitHub…", "正在向 GitHub 提交合并…"))
                  : overriding()
                    ? (runningOp()?.message ?? L("Updating review state on GitHub…", "正在向 GitHub 更新评审状态…"))
                    : (runningOp()?.message ?? feedback()?.text ?? lastOp()?.message ?? "")}
              </Text>
            </View>
          </If>
          </View>
        </Scroll>

        {/* What scrolls under the composer fades into the page, so no cut line of text shows below the capsule */}
        <View
          testID="pr-composer-scrim"
          style={{
            position: "absolute",
            left: 0,
            // clear of the scroll bar
            right: 14,
            bottom: 0,
            height: 96 + (touch && keyboardFrame().height === 0 ? safeArea().bottom : 0),
            pointerEvents: "none",
            backgroundImage: `linear-gradient(to bottom, ${alpha(colors.background, 0)}, ${alpha(colors.background, 0.86)} 45%, ${colors.background} 80%)`,
          }}
        />

        {/* Floating Noop Adaptive Liquid Glass Composer (identical feel to Main Chat & TaskDetail) */}
        <View
          onLayout={({ bounds }) => composerHeight.set(bounds.size.height)}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            paddingHorizontal: colPadX(),
            // clear of the home indicator, as the channel's composer
            paddingBottom: touch ? (keyboardFrame().height > 0 ? 8 : Math.max(12, safeArea().bottom + 8)) : 16,
            paddingTop: 6,
            pointerEvents: "box-none",
          }}
        >
          <If when={acting()}>
            <View testID="pr-act-hint" style={{ maxWidth: colMaxWidth(), width: "100%", alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24, paddingHorizontal: 4, marginBottom: 6 }}>
              <Text style={{ flexShrink: 1, fontSize: 13, color: colors.muted }}>{L("Sending starts the work. Edit it first if you like.", "发送后就开始执行，可以先改。")}</Text>
              <Button size="sm" variant="ghost" label={L("Cancel", "取消")} onPress={() => setDraft(pr().id, "")} />
            </View>
          </If>
          <View
            testID="pr-composer"
            style={{
              maxWidth: colMaxWidth(),
              width: "100%",
              alignSelf: "center",
              ...composerRow(composerFocused()),
            }}
          >
            <BaseInput
              testID="pr-composer-input"
              ref={(r) => (composerInput = r)}
              autoComplete="off"
              multiline
              value={composerText()}
              onFocus={() => composerFocused.set(true)}
              onBlur={() => composerFocused.set(false)}
              onChange={({ value }) => setDraft(pr().id, value)}
              submitBehavior={touch ? "newline" : "submit"}
              onSubmit={() => void sendComposer(pr())}
              placeholder={
                pr().activeTask
                  ? L(`Follow up in ${pr().activeTask!.id}…`, `在 ${pr().activeTask!.id} 中继续说…`)
                  : L(`Ask about #${pr().number}…`, `针对 #${pr().number} 提问或指示…`)
              }
              class="placeholder:text-faint"
              style={{ ...composerField(), maxHeight: 128 }}
            />
            <IconButton
              testID="pr-composer-send"
              variant="primary"
              icon="arrow-up"
              label={L("Send to Agent", "发送给 Agent")}
              disabled={!composerText().trim() || composerSending()}
              onPress={() => void sendComposer(pr())}
            />
          </View>
        </View>

        <If when={!usesFormSheet} else={sheets()}>
          {/* Clean Borderless Edit PR Title Dialog */}
          <Dialog
            open={editTitleOpen()}
            animation="fade"
            backdropClass="bg-scrim"
            onOpenChange={({ open }) => !open && editTitleOpen.set(false)}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
          >
            <View
              testID="pr-edit-title-dialog"
              style={{
                width: "100%",
                maxWidth: 480,
                padding: 20,
                gap: 14,
                borderRadius: 16,
                borderCurve: "continuous",
                backgroundColor: colors.popover,
                boxShadow: isDark()
                  ? "0 20px 56px rgba(0,0,0,0.58), 0 0 0 0.5px rgba(255,255,255,0.10)"
                  : "0 18px 48px rgba(15,23,42,0.16), 0 0 0 0.5px rgba(15,23,42,0.08)",
              }}
            >
              <Text role="header" style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>
                {L(`Edit title · #${pr().number}`, `修改标题 · #${pr().number}`)}
              </Text>
              {titleField()}
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Button variant="secondary" pill glass label={L("Cancel", "取消")} onPress={() => editTitleOpen.set(false)} />
                <Button
                  testID="pr-edit-title-save"
                  pill
                  glass
                  variant="primary"
                  label={L("Save", "保存")}
                  loading={busyOp() === "title"}
                  disabled={!editTitleDraft().trim() || !!busyOp()}
                  onPress={() => void submitEditTitle(pr())}
                />
              </View>
            </View>
          </Dialog>

          {/* Owner Override Dialog (centered over scrim) */}
          <Dialog
            open={overrideOpen()}
            animation="fade"
            backdropClass="bg-scrim"
            onOpenChange={({ open }) => !open && overrideOpen.set(false)}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16, pointerEvents: "box-none" }}
          >
            <View style={{ width: "100%", maxWidth: 440, borderRadius: 16, borderCurve: "continuous", backgroundColor: colors.popover, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
              <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 10, height: 48, borderBottomWidth: 0.5, borderBottomColor: colors.line }}>
                <Text role="header" style={{ flex: 1, fontSize: 15, fontWeight: "600", color: colors.text }}>
                  {L(`Override review · #${pr().number}`, `改判评审状态 · #${pr().number}`)}
                </Text>
                <CloseButton label={L("Close", "关闭")} shortcut="Esc" onPress={() => overrideOpen.set(false)} />
              </View>
              <View style={{ padding: 20, gap: 14 }}>
                {overrideFields()}
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                  <Button variant="secondary" pill glass label={L("Cancel", "取消")} onPress={() => overrideOpen.set(false)} />
                  <Button
                    testID="pr-override-confirm"
                    pill
                    glass
                    variant={overrideTarget() === "approved" ? "success" : "primary"}
                    label={reasonMissing() ? L("Go on without a reason", "不写原因，继续") : L("Apply", "确认改判")}
                    disabled={held()}
                    onPress={() => void submitOverride(pr())}
                  />
                </View>
              </View>
            </View>
          </Dialog>
        </If>
      </View>
      </View>
    );
  };

  const emptyDetail = () => (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 36, gap: 10 }}>
      <Icon name="git-pr" size={28} tint={colors.faint} />
      <Text style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>{L("Pick a Pull Request", "选择一条 Pull Request")}</Text>
      <Text style={{ fontSize: 13.5, color: colors.muted, textAlign: "center", maxWidth: 320, lineHeight: 20 }}>
        {L("Approved PRs sit at the top so you can review internal notes and merge in one click.", "已通过评审的 PR 排在最前面，点开即可浏览内部结论并一键合并。")}
      </Text>
    </View>
  );

  // Wide: side-by-side list + decision detail (or zoomed full-width detail). Else the list, or one PR, by itself.
  return (
    <View testID="prs-page" style={{ flex: 1, flexDirection: "row", minWidth: 0 }}>
      <If when={!props.alone && !zoomed()}>{listColumn()}</If>
      <If when={props.wide || props.alone}>
        <If when={!!current()} else={props.alone ? undefined : emptyDetail()}>
          <Each of={current() ? [current()!] : []} key={(p) => p.id}>
            {(p) => detailPane(p)}
          </Each>
        </If>
      </If>
      <PrMergeDialog bridge={b} merge={merge} />
    </View>
  );
}
