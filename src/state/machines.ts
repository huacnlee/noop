// noop: the Machines page's pure logic (no UI, no I/O): what each machine is, the fleet's figures, and where the map draws
// the machines and the lines to them.
import { loadOf, osOf, type HostInfo, type Status } from "./hub";

/** The computers the app can draw (src/ui/machine-art.tsx). */
export type MachineKind = "laptop" | "mini" | "studio" | "imac" | "tower" | "server";

/** What a machine says about its hardware (backend/src/hardware.ts). */
export type Hardware = {
  /** The maker's name for it: "Mac mini", "ThinkPad X1 Carbon Gen 11". */
  model?: string;
  /** "Apple M4 Pro", "AMD Ryzen 9 7900X 12-Core Processor". */
  chip?: string;
  /** SMBIOS chassis type (3 desktop, 10 notebook, 23 rack mount …). */
  chassis?: number;
};

/** A machine the hub knows but has not heard from lately. */
export type AwayHost = Pick<HostInfo, "host" | "caps" | "seen" | "os" | "arch" | "hw">;

/** A machine on the map, online or away. */
export type Machine = HostInfo & { away?: boolean };

const LAPTOP_CHASSIS = [8, 9, 10, 14, 30, 31, 32];
const SERVER_CHASSIS = [1, 17, 23, 28, 29];

/** Which drawing stands for a machine: its reported hardware first, then what its name says, then its system. */
export function machineKind(h: Pick<HostInfo, "host" | "caps" | "os" | "hw">): MachineKind {
  const byName = (s: string): MachineKind | null =>
    /macbook|laptop|notebook|thinkpad|book\b/i.test(s) ? "laptop" : /studio/i.test(s) ? "studio" : /imac/i.test(s) ? "imac" : /mini/i.test(s) ? "mini" : null;
  const model = h.hw?.model ?? "", chassis = h.hw?.chassis;
  if (chassis && LAPTOP_CHASSIS.includes(chassis)) return "laptop";
  if (chassis && SERVER_CHASSIS.includes(chassis)) return "server";
  if (chassis === 13) return "imac";
  const known = byName(model);
  if (known) return known;
  if (/mac pro/i.test(model)) return "tower";
  if (model || chassis) return "tower";
  return byName(h.host) ?? (/server|cloud|vps|ec2|node/i.test(h.host) ? "server" : (h.os ?? osOf(h as HostInfo)) === "macos" ? "mini" : "tower");
}

/** A processor's name as people say it: "13th Gen Intel(R) Core(TM) i7-13700K" → "Core i7-13700K". */
export function chipName(chip: string | undefined): string {
  return (chip ?? "")
    .replace(/\((R|TM)\)/gi, "").replace(/@.*$/, "").replace(/\b\d+th Gen\b/i, "").replace(/\b(\w+-Core )?Processor\b.*$/i, "").replace(/\bw(ith|\/) .*$/i, "").replace(/\bCPU\b/, "")
    .replace(/^\s*(Apple|AMD|Intel)\s+/i, "").replace(/\s+/g, " ").trim();
}

const SOLD_GB = [4, 8, 16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 384, 512];
/** The memory a machine was sold with: it reports decimal gigabytes, less what its firmware keeps ("34" is a 32 GB machine). */
export function memoryGB(h: Pick<HostInfo, "stats">): number | null {
  const gb = Number(h.stats?.memTotalGB);
  if (!(gb > 0)) return null;
  const real = (gb * 1e9) / 2 ** 30;
  return SOLD_GB.find((s) => Math.abs(s - real) / s < 0.07) ?? Math.round(real);
}

const OS_NAME: Record<string, string> = { macos: "macOS", linux: "Linux", windows: "Windows" };
export const osName = (h: Pick<HostInfo, "os" | "caps">) => { const os = h.os ?? osOf(h as HostInfo); return OS_NAME[os] ?? os; };

/** One line on what a machine is: "M4 Pro · 64 GB", or its system while it has not said. */
export function hardwareLine(h: HostInfo): string {
  const gb = memoryGB(h);
  return [chipName(h.hw?.chip) || [osName(h), h.arch].filter(Boolean).join(" "), gb ? `${gb} GB` : ""].filter(Boolean).join(" · ");
}

/** CPU, memory and disk in use, in percent; null where the machine does not say. */
export function usageOf(h: HostInfo): { cpu: number | null; mem: number | null; disk: number | null } {
  const pct = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.min(100, Math.round(x))) : null);
  const free = (x: unknown) => { const p = pct(x); return p === null ? null : 100 - p; };
  return { cpu: pct(h.stats?.cpuBusyPct) ?? (h.stats?.loadRatio === undefined ? null : loadOf(h)), mem: free(h.stats?.memFreePct), disk: free(h.stats?.diskFreePct) };
}

/** Every machine in a lasting order, so none moves as work comes and goes: the primary, the others by name, then the away ones. */
export function machinesOf(s: Status | null): Machine[] {
  const byName = (a: { host: string }, b: { host: string }) => a.host.localeCompare(b.host, "en", { numeric: true });
  const online = [...(s?.hosts ?? [])].sort((a, b) => Number(!!b.primary) - Number(!!a.primary) || byName(a, b));
  const away = (s?.away ?? []).filter((a) => !online.some((h) => h.host === a.host)).sort(byName);
  return [...online, ...away.map((h) => ({ ...h, away: true }))];
}

/** How many agents work on a machine: the tasks listed for it. Its own count comes with a heartbeat, minutes late, so it
 *  only stands in for a list an older hub does not send. */
export const workingOn = (h: HostInfo) => h.running?.length ?? h.busy ?? 0;

/** The fleet in numbers: `working` tasks run on `busy` of its machines. */
export function fleetTotals(s: Status | null): { online: number; known: number; cores: number; working: number; busy: number; done: number } {
  const all = machinesOf(s), on = all.filter((m) => !m.away);
  return {
    online: on.length, known: all.length,
    cores: on.reduce((n, h) => n + (h.stats?.cores ?? 0), 0),
    working: on.reduce((n, h) => n + workingOn(h), 0),
    busy: on.filter((h) => workingOn(h) > 0).length,
    done: s?.tasks.done ?? 0,
  };
}

type Account = NonNullable<HostInfo["accounts"]>[number];
/** An AI account and how it is on each machine that has it. */
export type FleetAccount = { key: string; cli: string; name: string; label?: string; auth?: string; on: { host: string; state: Account["state"]; until?: string; active?: boolean }[] };
/** The accounts of all machines, each once. */
export function fleetAccounts(hosts: HostInfo[]): FleetAccount[] {
  const out = new Map<string, FleetAccount>();
  for (const h of hosts) for (const a of h.accounts ?? []) {
    const key = `${a.cli}/${a.name}`;
    const row = out.get(key) ?? { key, cli: a.cli, name: a.name, label: a.label, auth: a.auth, on: [] };
    row.label ??= a.label;
    row.on.push({ host: h.host, state: a.state, until: a.until, active: a.active });
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => a.cli.localeCompare(b.cli));
}

/** The agents at work on a machine, each once however many tasks it has there, in the order the tasks are listed. */
export const agentsOn = (h: HostInfo): string[] => [...new Set((h.running ?? []).map((t) => t.agent))];

// ---------------------------------------------------------------- the map

export type Point = { x: number; y: number };
/** A line of the map: SVG path data and its length in points. */
export type Link = { d: string; length: number };

const n = (v: number) => String(Math.round(v * 100) / 100);
/** The length of a cubic Bézier curve, close enough to move a light along it. */
function curveLength(a: Point, b: Point, c: Point, d: Point): number {
  let sum = 0, last = a;
  for (let i = 1; i <= 32; i++) {
    const t = i / 32, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    const p = { x: w[0] * a.x + w[1] * b.x + w[2] * c.x + w[3] * d.x, y: w[0] * a.y + w[1] * b.y + w[2] * c.y + w[3] * d.y };
    sum += Math.hypot(p.x - last.x, p.y - last.y);
    last = p;
  }
  return sum;
}

/** From the hub at the left to a machine at the right: it leaves and arrives level, so the lines open as a fan. */
export function fanLink(from: Point, to: Point): Link {
  const mid = (to.x - from.x) * 0.52, b = { x: from.x + mid, y: from.y }, c = { x: to.x - mid, y: to.y };
  return { d: `M${n(from.x)} ${n(from.y)}C${n(b.x)} ${n(b.y)} ${n(c.x)} ${n(c.y)} ${n(to.x)} ${n(to.y)}`, length: curveLength(from, b, c, to) };
}

/** From the hub above, down a trunk they all share and off to a machine at its right, as a commit graph branches. */
export function branchLink(from: Point, to: Point, radius = 14): Link {
  const r = Math.min(radius, to.x - from.x, to.y - from.y), k = r * 0.5523;
  const a = { x: from.x, y: to.y - r }, d = { x: from.x + r, y: to.y };
  const b = { x: a.x, y: a.y + k }, c = { x: d.x - k, y: d.y };
  return {
    d: `M${n(from.x)} ${n(from.y)}V${n(a.y)}C${n(b.x)} ${n(b.y)} ${n(c.x)} ${n(c.y)} ${n(d.x)} ${n(d.y)}H${n(to.x)}`,
    length: a.y - from.y + curveLength(a, b, c, d) + (to.x - d.x),
  };
}

/** A light's way in the map's one clock, as shares of a turn: it sets out at `from` and arrives at `to`. */
export type Turn = { from: number; to: number };
/** One turn of the clock: the lights set out one after another, never as a volley, and the map rests before the next turn. */
export function turnsOf(count: number): { duration: number; turns: Turn[] } {
  const travel = 1300, apart = count > 6 ? 420 : 700, rest = 2200;
  const duration = travel + Math.max(0, count - 1) * apart + rest;
  return { duration, turns: Array.from({ length: count }, (_, i) => ({ from: (60 + i * apart) / duration, to: (60 + i * apart + travel) / duration })) };
}
