/**
 * Machines: the whole fleet on one page. The map shows how Noop is built: the hub, a line to each machine, and the agents at
 * work there. It is made to be looked at and shared, so it names machines and agents but never a task, an address or an
 * account. What is private (task titles, accounts) sits in the two lists under it.
 *
 * It looks like the Pull Requests page: flat grey cards with no edge or shadow, text in three strengths, one blue for what is
 * live. Red is kept for a machine that is running out of something.
 */
import type { AnimatedNode, CanvasRenderingContext2D, ImageAsset, JSX } from "nsh";
import { Canvas, computed, createAnimatedValue, createMotion, effect, Image, Path2D, reduceMotion, Scroll, signal, Text, View } from "nsh";
import { agentDisplayName, avatarOf } from "../state/avatars";
import { type HostInfo, type Status } from "../state/hub";
import { L, lang } from "../state/i18n";
import { agentsOn, branchLink, fanLink, fleetAccounts, fleetTotals, hardwareLine, type Link, type Machine, machineKind, machinesOf, type Turn, turnsOf, usageOf, workingOn } from "../state/machines";
import { statusColor } from "../ui/controls";
import { MachineArt } from "../ui/machine-art";
import { alpha, colors, focusRing, isDark } from "../ui/theme";
import { corner, duration, touch } from "../ui/tokens";

const MAX_WIDTH = 1000;
/** The most faces shown at a machine; the number beside them counts its tasks. */
const FACES = 4, FACE = 22;
/** A machine's row, and the one that carries its figures on a line of their own. */
const ROW = 60, TALL_ROW = 92;
/** The figures' column names, over the rows. */
const HEAD = 26;
const PAD = 14;
/** The hub's tile; the room it takes at the left of a wide map, and the lines' room beside it. */
const TILE = 48, HUB = 128, FAN = 132, HUB_ROOM = 140;
/** The hub's row on top of a narrow map, and from the map's edge to the machines' ends of the lines. */
const HUB_ROW = 60, TRUNK = 60;

/** A card: the grey of the Pull Requests page's, with no edge. */
const plate = () => `color-mix(in srgb, ${isDark() ? "#ffffff 5%" : "#000000 3.2%"}, ${colors.background})`;
/** The text color thinned into the card. Solid, so lines that share a stretch do not add up to a darker one. */
const ink = (share: number) => `color-mix(in srgb, ${colors.text} ${share * 100}%, ${plate()})`;
const rowHover = () => ({ backgroundColor: alpha(colors.text, isDark() ? 0.045 : 0.03) });
const rowPress = () => ({ backgroundColor: alpha(colors.text, isDark() ? 0.1 : 0.065) });

const count = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
const nameOf = (agent: string) => agentDisplayName(agent, lang() === "zh");

/** An agent's picture, or its initial when it has none. */
function Portrait(props: { agent: string; size: number }) {
  const round = () => ({ width: props.size, height: props.size, borderRadius: props.size / 2, flexShrink: 0 });
  return (
    <If when={avatarOf(props.agent)} else={
      <View style={{ ...round(), alignItems: "center", justifyContent: "center", backgroundColor: ink(0.1) }}>
        <Text style={{ fontSize: 10.5, fontWeight: "600", color: colors.muted }}>{props.agent.slice(0, 1).toUpperCase()}</Text>
      </View>
    }>
      {(src) => <Image src={src()} accessibilityLabel="" style={round()} />}
    </If>
  );
}

function Face(props: { agent: string; first: boolean }) {
  const pop = createMotion({ enter: "popIn" });
  return (
    <View style={{ width: FACE + 4, height: FACE + 4, borderRadius: FACE / 2 + 2, alignItems: "center", justifyContent: "center", backgroundColor: plate(), marginLeft: props.first ? 0 : -8, ...pop.style }}>
      <Portrait agent={props.agent} size={FACE} />
    </View>
  );
}

/** Who is at work on a machine, each agent once, and how many tasks they have there. */
function Crew(props: { machine: Machine; seen: string }) {
  const crew = () => agentsOn(props.machine), n = () => workingOn(props.machine);
  const note = () => props.machine.away ? (props.seen ? L(`Seen ${props.seen} ago`, `${props.seen}前在线`) : L("Offline", "离线")) : n() ? String(n()) : L("Idle", "空闲");
  return (
    <View testID={`faces-${props.machine.host}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 7, flexShrink: 0 }}>
      <If when={!props.machine.away && crew().length}>
        <View style={{ flexDirection: "row" }}>
          <Each of={crew().slice(0, FACES)} key={(a) => a}>{(a, i) => <Face agent={a()} first={i() === 0} />}</Each>
        </View>
      </If>
      <Text style={{ minWidth: n() && !props.machine.away ? 16 : 0, textAlign: "right", fontSize: n() && !props.machine.away ? 13 : 12, lineHeight: 18, fontWeight: n() && !props.machine.away ? "600" : "400", color: n() && !props.machine.away ? colors.text : colors.faint, fontVariant: ["tabular-nums"] }}>{note()}</Text>
    </View>
  );
}

const USAGE = (): { key: "cpu" | "mem" | "disk"; label: string }[] => [{ key: "cpu", label: "CPU" }, { key: "mem", label: L("Memory", "内存") }, { key: "disk", label: L("Disk", "磁盘") }];
/** A figure's column. */
const COLUMN = { width: 52, flexShrink: 0 } as const;

/** How full something is: a number over a hairline. Quiet until it is nearly full. */
function Meter(props: { label?: string; pct: number | null }) {
  const full = () => (props.pct ?? 0) >= 90;
  return (
    <View style={{ ...(props.label ? { flex: 1 } : COLUMN), gap: 5 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <If when={props.label}><Text style={{ fontSize: 11, lineHeight: 14, color: colors.faint }}>{props.label}</Text></If>
        <Text style={{ fontSize: props.label ? 11 : 12, lineHeight: 14, fontWeight: full() ? "600" : "400", color: full() ? colors.danger : colors.muted, fontVariant: ["tabular-nums"] }}>{props.pct === null ? "–" : `${props.pct}%`}</Text>
      </View>
      <View style={{ height: 2, borderRadius: 1, backgroundColor: alpha(colors.text, 0.08), overflow: "hidden" }}>
        <View style={{ height: 2, borderRadius: 1, transformOrigin: "left", transform: [{ scaleX: (props.pct ?? 0) / 100 }], backgroundColor: full() ? colors.danger : alpha(colors.text, 0.38), transitionProperty: "transform, background-color", transitionDuration: reduceMotion() ? 0 : 600, transitionTimingFunction: "ease-out" }} />
      </View>
    </View>
  );
}

/** Where a line ends at a machine. As a light arrives, a ring opens from it and fades. */
function Port(props: { machine: Machine; clock: AnimatedNode; turn?: Turn }) {
  const ring = computed(() => {
    const t = props.turn;
    if (!t) return null;
    const inputRange = [t.to, Math.min(0.999, t.to + (t.to - t.from) * 0.75)];
    return { opacity: props.clock.interpolate({ inputRange: [t.to - 0.001, ...inputRange], outputRange: [0, 0.55, 0] }), transform: [{ scale: props.clock.interpolate({ inputRange, outputRange: [0.5, 1.9], easing: "easeOut" }) }] };
  });
  return (
    <View style={{ width: 9, height: 9, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
      <If when={ring()}>
        {(r) => <View style={{ position: "absolute", left: -2, top: -2, width: 13, height: 13, borderRadius: 6.5, borderWidth: 1.25, borderColor: colors.info, pointerEvents: "none", ...r() }} />}
      </If>
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: props.machine.away ? ink(0.24) : statusColor("online") }} />
    </View>
  );
}

function MachineRow(props: { machine: Machine; index: number; columns: boolean; clock: AnimatedNode; turn?: Turn; seen: string; onOver: (over: boolean) => void; onPress?: () => void }) {
  const m = () => props.machine, use = () => usageOf(m());
  const spoken = () => [m().host, m().primary ? L("primary", "主控机") : "", m().away ? L("Offline", "离线") : workingOn(m()) ? L(`${workingOn(m())} at work`, `${workingOn(m())} 个在工作`) : L("Idle", "空闲"),
    agentsOn(m()).map(nameOf).join(", "), hardwareLine(m()),
    m().away ? "" : USAGE().filter((u) => use()[u.key] !== null).map((u) => `${u.label} ${use()[u.key]}%`).join(", ")].filter(Boolean).join(", ");
  const rise = createMotion({ enter: "fadeIn", delay: 160 + Math.min(props.index, 10) * 45, duration: 320 });
  return (
    <View style={{ height: props.columns ? ROW : TALL_ROW, justifyContent: "center", ...rise.style }}>
      <View
        testID={`machine-${m().host}`}
        role={props.onPress ? "button" : undefined}
        accessibilityLabel={spoken()}
        onPress={props.onPress}
        onMouseEnter={() => props.onOver(true)}
        onMouseLeave={() => props.onOver(false)}
        hoverStyle={props.onPress ? rowHover() : undefined}
        activeStyle={props.onPress ? rowPress() : undefined}
        focusVisibleStyle={focusRing()}
        style={{ flex: 1, marginVertical: 2, paddingLeft: 6, paddingRight: 12, gap: 8, justifyContent: "center", borderRadius: 10, borderCurve: "continuous", cursor: "default", transitionProperty: "background-color", transitionDuration: duration.quick }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Port machine={m()} clock={props.clock} turn={props.turn} />
          <MachineArt kind={machineKind(m())} height={27} tint={m().away ? colors.faint : colors.muted} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <Text style={{ flexShrink: 1, minWidth: 0, numberOfLines: 1, fontSize: touch ? 15 : 13.5, lineHeight: 18.5, fontWeight: "600", color: m().away ? colors.faint : colors.text }}>{m().host}</Text>
              <If when={m().primary}><Text style={{ flexShrink: 0, fontSize: 11.5, lineHeight: 15, color: colors.faint }}>{L("Primary", "主控机")}</Text></If>
            </View>
            <Text style={{ numberOfLines: 1, fontSize: 11.5, lineHeight: 15, color: colors.faint }}>{hardwareLine(m())}</Text>
          </View>
          <Crew machine={m()} seen={props.seen} />
          <If when={props.columns}>
            <View style={{ flexDirection: "row", gap: 16, marginLeft: 16 }}>
              <Each of={USAGE()} key={(u) => u.key}>{(u) => <If when={!m().away} else={<View style={COLUMN} />}><Meter pct={use()[u().key]} /></If>}</Each>
            </View>
          </If>
        </View>
        <If when={!props.columns}>
          {/* kept for an offline machine too: its line ends at the same height as the others' */}
          <View style={{ flexDirection: "row", gap: 14, paddingLeft: 21, height: 21 }}>
            <Each of={m().away ? [] : USAGE()} key={(u) => u.key}>{(u) => <Meter label={u().label} pct={use()[u().key]} />}</Each>
          </View>
        </If>
      </View>
    </View>
  );
}

/** How the app and the hub stand: `away` is a Worker that answers for a primary that does not. */
type HubLink = "live" | "connecting" | "away";

/** The light on a line: strokes of these lengths, all ending at its head, add up to a tail that thins out. */
const TAIL = [[72, 0.14], [46, 0.22], [24, 0.4], [9, 0.9]] as const;

/** The hub, the machines and the lines between them: the hub at the left of a wide map, above the machines on a narrow one. */
function FleetMapView(props: { status: Status | null; link: HubLink; shown: boolean; logo: { dark: ImageAsset; light: ImageAsset }; since: (iso?: string) => string; over: string | null; onOver: (host: string, over: boolean) => void; onMachine: (host: string) => void }) {
  const width = signal(0);
  const machines = computed(() => machinesOf(props.status));
  const size = computed(() => machines().length);
  const fan = computed(() => width() >= 760), columns = computed(() => width() >= 600);
  const row = () => (columns() ? ROW : TALL_ROW);
  const head = () => PAD + (fan() ? 0 : HUB_ROW) + (columns() ? HEAD : 0);
  /** One or two machines take less room than the hub with its name beside them: they stand at its middle. */
  const room = () => Math.max(size() * row(), fan() ? HUB_ROOM : size() ? 0 : row());
  const middle = () => head() + room() / 2;
  const top = () => middle() - (size() * row()) / 2;
  /** Where the machines' rows start; a port sits 10 points in. */
  const left = () => (fan() ? HUB + FAN : TRUNK) - 10;
  const links = computed((): Link[] => Array.from({ length: size() }, (_, i) => {
    const to = { x: left() + 4, y: top() + i * row() + (columns() ? row() / 2 : 31) };
    return fan() ? fanLink({ x: (HUB + TILE) / 2 + 10, y: middle() }, to) : branchLink({ x: PAD + 20, y: PAD + 46 }, to);
  }));
  /** The machines with agents at work, by value: every status brings new objects, and the lights would start again with each. */
  const live = computed(() => (props.link === "live" ? machines().map((m, i) => (!m.away && workingOn(m) > 0 ? i : -1)).filter((i) => i >= 0).join(",") : ""));
  const moving = computed(() => props.shown && !reduceMotion() && live() !== "");
  const turns = computed(() => { const on = live() === "" ? [] : live().split(",").map(Number), t = turnsOf(on.length); return { duration: t.duration, at: new Map(on.map((i, k) => [i, t.turns[k]])) }; });
  // One clock for every light and every ring, so a ring opens when its light arrives.
  const clock = createAnimatedValue(0);
  effect(() => {
    if (!moving()) { clock.set(0); return; }
    clock.keyframes([0, 1], { duration: turns().duration, iterations: "infinite", easing: "linear", frameRate: 60 });
  });
  /** The lines draw themselves from the hub once, as the page opens. */
  const drawn = createAnimatedValue(reduceMotion() ? 1 : 0);
  effect(() => { if (width() > 0 && size() > 0) drawn.timing(1, { duration: 720, easing: "easeInOut" }); });
  const drawLines = (cx: CanvasRenderingContext2D) => {
    const all = machines(), on = turns().at;
    cx.lineCap = "round";
    // where lines share a stretch the strongest is drawn last: at rest, then at work, then the one pointed at
    const rank = (i: number) => (all[i]?.host === props.over ? 2 : on.has(i) ? 1 : 0);
    const order = links().map((_, i) => i).sort((a, b) => rank(a) - rank(b));
    for (const i of order) {
      const l = links()[i], m = all[i];
      if (!m) continue;
      const mine = props.over === m.host;
      cx.strokeStyle = ink(mine ? 0.5 : m.away ? 0.2 : on.has(i) ? 0.2 : 0.13);
      cx.lineWidth = 1.25;
      if (m.away) { cx.setLineDash([0.01, 5]); cx.lineDashOffset = 0; cx.globalAlpha = drawn; }
      else { cx.setLineDash([l.length, l.length + 8]); cx.lineDashOffset = drawn.interpolate({ inputRange: [0, 1], outputRange: [l.length + 1, 0] }); cx.globalAlpha = 1; }
      cx.stroke(new Path2D(l.d));
    }
  };
  const drawLights = (cx: CanvasRenderingContext2D) => {
    cx.lineWidth = 1.5;
    cx.strokeStyle = colors.info;
    for (const [i, t] of turns().at) {
      const l = links()[i];
      if (!l) continue;
      const path = new Path2D(l.d), reach = l.length + TAIL[0][0];
      for (const [len, strength] of TAIL) {
        const gap = reach + 200, whole = 2 * len + gap;
        cx.setLineDash([len, gap]);
        // the head runs to the machine, then the tail follows it in
        cx.lineDashOffset = clock.interpolate({ inputRange: [0, t.from, t.to, t.to + (t.to - t.from) * 0.3], outputRange: [whole, whole, whole - l.length, whole - reach], easing: "easeInOut" });
        cx.globalAlpha = strength;
        cx.stroke(path);
      }
    }
  };
  const layer = { position: "absolute", left: 0, top: 0, bottom: 0, pointerEvents: "none" } as const;
  const state = () => (props.link === "live" ? L("Connected", "已连接") : props.link === "away" ? L("Primary offline", "主控机离线") : L("Connecting…", "连接中…"));
  const Tile = () => (
    <View style={{ width: fan() ? TILE : 40, height: fan() ? TILE : 40, flexShrink: 0, borderRadius: fan() ? 13 : 11, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: colors.light }}>
      <Image src={isDark() ? props.logo.light : props.logo.dark} accessibilityLabel="" style={{ width: fan() ? 29 : 24, height: fan() ? 29 : 24 }} />
    </View>
  );
  return (
    <View testID="fleet-map" onLayout={({ bounds }) => width.set(bounds.size.width)} style={{ height: head() + room() + PAD, borderRadius: corner.group, borderCurve: "continuous", backgroundColor: plate(), overflow: "hidden" }}>
      <If when={width() > 0}>
        <Canvas style={{ ...layer, width: left() + 6 }} draw={drawLines} />
        <If when={moving()}><Canvas style={{ ...layer, width: left() + 6 }} draw={drawLights} /></If>
        <If when={fan()} else={
          <View style={{ position: "absolute", left: PAD, right: PAD, top: PAD, flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Tile />
            <View style={{ gap: 1 }}>
              <Text style={{ fontSize: 13.5, lineHeight: 18.5, fontWeight: "600", color: colors.text }}>Noop</Text>
              <Text style={{ fontSize: 11.5, lineHeight: 15, color: props.link === "live" ? colors.faint : colors.warn }}>{state()}</Text>
            </View>
          </View>
        }>
          {/* the tile's middle is the lines' start; its name hangs under it */}
          <View style={{ position: "absolute", left: 0, width: HUB, top: middle() - TILE / 2, alignItems: "center" }}>
            <Tile />
            <Text style={{ marginTop: 9, fontSize: 13.5, lineHeight: 18.5, fontWeight: "600", color: colors.text }}>Noop</Text>
            <Text style={{ fontSize: 11.5, lineHeight: 15, color: props.link === "live" ? colors.faint : colors.warn }}>{state()}</Text>
          </View>
        </If>
        <If when={columns() && size()}>
          <View style={{ position: "absolute", top: top() - HEAD + 4, right: PAD - 4 + 12, flexDirection: "row", gap: 16 }}>
            <Each of={USAGE()} key={(u) => u.key}>{(u) => <Text style={{ ...COLUMN, fontSize: 11, lineHeight: 15, color: colors.faint }}>{u().label}</Text>}</Each>
          </View>
        </If>
        <View style={{ position: "absolute", top: top(), left: left() - 6, right: PAD - 4 }}>
          <Each of={machines()} key={(m) => m.host}>
            {(m, i) => (
              <MachineRow machine={m()} index={i()} columns={columns()} clock={clock} turn={moving() ? turns().at.get(i()) : undefined} seen={props.since(m().seen)}
                onOver={(on) => props.onOver(m().host, on)} onPress={m().away ? undefined : () => props.onMachine(m().host)} />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function Panel(props: { title: string; note?: string; testID: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} style={{ paddingTop: 12, paddingBottom: 8, borderRadius: corner.group, borderCurve: "continuous", backgroundColor: plate() }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: PAD, paddingBottom: 6 }}>
        <Text role="header" style={{ fontSize: 13, lineHeight: 18, fontWeight: "600", color: colors.text }}>{props.title}</Text>
        <Text style={{ fontSize: 11.5, lineHeight: 15, color: colors.faint, fontVariant: ["tabular-nums"] }}>{props.note ?? ""}</Text>
      </View>
      {props.children}
    </View>
  );
}

/** An account on one machine: filled where it is in use, a ring where it could be, red where it needs a sign-in, grey where it rests. */
const accountDot = (state: string, active?: boolean) =>
  state === "login" ? { backgroundColor: colors.danger } : state === "ok" ? (active ? { backgroundColor: colors.up } : { borderWidth: 1.25, borderColor: colors.up }) : { backgroundColor: alpha(colors.text, 0.16) };

export function MachinesPage(props: {
  status: Status | null;
  connected: boolean;
  /** On screen now: under another page, or with the app in the background, the dots rest. */
  shown: boolean;
  wide: boolean;
  logo: { dark: ImageAsset; light: ImageAsset };
  /** "5 min", "2 h" since a moment. */
  since: (iso?: string) => string;
  /** An AI account's name as the settings show it. */
  accountTitle: (a: { cli: string; name: string; label?: string }) => string;
  onMachine: (host: string) => void;
  onTask: (id: string) => void;
}) {
  const hosts = (): HostInfo[] => props.status?.hosts ?? [];
  const working = computed(() => hosts().flatMap((h) => (h.running ?? []).map((t) => ({ ...t, host: h.host }))).sort((a, b) => (b.started ?? "").localeCompare(a.started ?? "")));
  const accounts = computed(() => fleetAccounts(hosts()));
  const accountNote = (a: ReturnType<typeof fleetAccounts>[number]) => {
    const n = (state: string) => a.on.filter((x) => x.state === state).length, used = a.on.filter((x) => x.active).length;
    return [
      n("login") ? L(`sign in on ${n("login")}`, `${n("login")} 台需登录`) : "",
      n("cooldown") ? L(`cooling down on ${n("cooldown")}`, `${n("cooldown")} 台冷却中`) : "",
      used ? L(`in use on ${used}`, `${used} 台在用`) : n("ok") ? L("ready", "可用") : "",
      n("off") === a.on.length ? L("paused", "已暂停") : "",
    ].filter(Boolean).join(" · ");
  };
  const total = computed(() => fleetTotals(props.status));
  /** The machine pointed at, in the map or by one of its tasks: its line comes forward, and from the map its tasks stand out. */
  const over = signal<{ host: string; map: boolean } | null>(null);
  const point = (host: string, map: boolean, on: boolean) => { if (on) over.set({ host, map }); else if (over()?.host === host) over.set(null); };
  const aside = (host: string) => { const o = over(); return !!o?.map && o.host !== host && working().some((t) => t.host === o.host); };
  const headline = () => {
    const { working: n, busy: b, online: m } = total();
    if (!props.status) return L("Connecting…", "连接中…");
    return n ? L(`${n} agent${n === 1 ? "" : "s"} at work on ${b} machine${b === 1 ? "" : "s"}`, `${n} 个 Agent 正在 ${b} 台机器上工作`) : m ? L(`${m} machine${m === 1 ? "" : "s"} ready for work`, `${m} 台机器空闲，随时可以开工`) : L("No machine is online", "没有机器在线");
  };
  const row = { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch ? 52 : 46, paddingHorizontal: 8, marginHorizontal: 6, borderRadius: 10, borderCurve: "continuous", cursor: "default", transitionProperty: "background-color", transitionDuration: duration.quick } as const;
  const name = { fontSize: touch ? 15 : 13.5, lineHeight: 18.5, fontWeight: "500", numberOfLines: 1 } as const;
  const meta = { fontSize: 11.5, lineHeight: 15, fontVariant: ["tabular-nums"] as ["tabular-nums"], numberOfLines: 1 } as const;
  return (
    <Scroll testID="machines" style={{ flex: 1 }}>
      <View style={{ width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center", paddingHorizontal: props.wide ? 24 : 16, paddingTop: props.wide ? 22 : 16, paddingBottom: 32, gap: 16 }}>
        <View testID="fleet-totals" style={{ gap: 5, paddingBottom: 2 }}>
          <Text role="header" style={{ fontSize: props.wide ? 21 : 19, lineHeight: props.wide ? 29 : 26, fontWeight: "700", letterSpacing: -0.3, color: colors.text, fontVariant: ["tabular-nums"] }}>{headline()}</Text>
          <Text style={{ fontSize: 12.5, lineHeight: 17, color: colors.faint, fontVariant: ["tabular-nums"] }}>
            {[total().known > total().online ? L(`${total().online}/${total().known} online`, `${total().online}/${total().known} 台在线`) : "", total().cores ? L(`${count(total().cores)} CPU cores`, `${count(total().cores)} 个 CPU 核心`) : "", L(`${count(total().done)} tasks done`, `已完成 ${count(total().done)} 个任务`)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <FleetMapView status={props.status} link={props.status?.hub?.online === false ? "away" : props.connected ? "live" : "connecting"} shown={props.shown} logo={props.logo} since={props.since} over={over()?.host ?? null} onOver={(host, on) => point(host, true, on)} onMachine={props.onMachine} />
        <View style={{ flexDirection: props.wide ? "row" : "column", alignItems: props.wide ? "flex-start" : "stretch", gap: 16 }}>
          <View style={props.wide ? { flex: 3, minWidth: 0 } : undefined}>
            <Panel testID="fleet-tasks" title={L("Working now", "正在工作")} note={working().length ? String(working().length) : undefined}>
              <If when={working().length} else={<Text style={{ paddingHorizontal: PAD, paddingVertical: 8, fontSize: 13.5, color: colors.faint }}>{L("Everyone is free", "大家都空着")}</Text>}>
                <Each of={working()} key={(t) => t.id}>
                  {(t) => (
                    <View role="button" testID={`working-${t().id}`} accessibilityLabel={`${t().id} ${t().title}`} onPress={() => props.onTask(t().id)} onMouseEnter={() => point(t().host, false, true)} onMouseLeave={() => point(t().host, false, false)}
                      hoverStyle={rowHover()} activeStyle={rowPress()} focusVisibleStyle={focusRing()} style={{ ...row, opacity: aside(t().host) ? 0.35 : 1, transitionProperty: "background-color, opacity" }}>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ ...name, color: colors.text }}>{t().title}</Text>
                        <Text style={{ ...meta, color: colors.faint }}>{[nameOf(t().agent), t().host].join(" · ")}</Text>
                      </View>
                      <Text style={{ ...meta, flexShrink: 0, color: colors.faint }}>{props.since(t().started)}</Text>
                    </View>
                  )}
                </Each>
              </If>
            </Panel>
          </View>
          <If when={accounts().length}>
            <View style={props.wide ? { flex: 2, minWidth: 0 } : undefined}>
              <Panel testID="fleet-accounts" title={L("AI accounts", "AI 账号")} note={String(accounts().length)}>
                <Each of={accounts()} key={(a) => a.key}>
                  {(a) => (
                    <View testID={`fleet-account-${a().key}`} accessibilityLabel={`${props.accountTitle(a())}: ${accountNote(a())}`} style={row}>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ ...name, color: colors.text }}>{props.accountTitle(a())}</Text>
                        <Text style={{ ...meta, color: colors.faint }}>{[a().cli === "claude" ? "Claude" : a().cli === "codex" ? "Codex" : a().cli, accountNote(a())].filter(Boolean).join(" · ")}</Text>
                      </View>
                      {/* a dot per machine, so an account that runs out somewhere shows where the row's text only counts */}
                      <View style={{ flexShrink: 0, flexDirection: "row", gap: 5 }}>
                        <Each of={a().on}>{(x) => <View style={{ width: 7, height: 7, borderRadius: 3.5, ...accountDot(x().state, x().active) }} />}</Each>
                      </View>
                    </View>
                  )}
                </Each>
              </Panel>
            </View>
          </If>
        </View>
      </View>
    </Scroll>
  );
}
