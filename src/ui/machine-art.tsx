/**
 * Noop's drawings of computers, for the Machines page: one set of line drawings beside the Lucide icons, 48 × 36, each
 * centered, so they line up with the text beside them. They take one color, the text's, and carry no maker's mark.
 */
import { Image, View } from "nsh";
import type { MachineKind } from "../state/machines";
import { alpha, colors } from "./theme";
import { corner } from "./tokens";

/** A closed body: a hairline edge over the lightest wash of the same color. */
const body = (x: number, y: number, w: number, h: number, r: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#000" fill-opacity="0.06"/>`;
const dot = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="1" fill="#000" stroke="none"/>`;

const DRAW: Record<MachineKind, string> = {
  laptop: body(10, 7, 28, 19.5, 2.5) + `<path d="M4.5 29.2H43.5C43.5 30.9 42.3 32 40.6 32H7.4C5.7 32 4.5 30.9 4.5 29.2Z" fill="#000" fill-opacity="0.06"/><path d="M21 7.4V8.6H27V7.4"/>`,
  mini: body(9, 19, 30, 13, 4) + `<path d="M14.5 27H18M21 27H24.5"/>` + dot(33.5, 27),
  studio: body(9, 9, 30, 23, 4) + `<path d="M14.5 26.5H18M21 26.5H24.5"/>` + dot(33.5, 26.5),
  imac: body(7, 4, 34, 22, 2.5) + `<path d="M7.2 21H40.8M21.5 26L20.6 31.6M26.5 26L27.4 31.6M17 32H31"/>`,
  tower: body(15, 3, 18, 29, 3) + `<circle cx="24" cy="13.2" r="4.4"/><circle cx="24" cy="24" r="4.4"/>` + dot(24, 13.2) + dot(24, 24),
  server: [4, 13.75, 23.5].map((y) => body(7, y, 34, 8.5, 2) + `<path d="M12 ${y + 4.25}H21"/>` + dot(31.5, y + 4.25) + dot(35.5, y + 4.25)).join(""),
};

/** How far each drawing moves down to stand in the middle. */
const SHIFT: Record<MachineKind, number> = { laptop: -1.5, mini: -7.5, studio: -2.5, imac: 0, tower: 0.5, server: 0 };

const drawn = new Map<string, string>();
/** The picture as a data URI, its lines 1.25 points thick at `height`; drawn once per machine and height. */
export function machineArt(kind: MachineKind, height: number): string {
  const key = `${kind}:${height}`;
  let uri = drawn.get(key);
  if (!uri) {
    const line = (1.25 * 36) / height;
    uri = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="36" viewBox="0 0 48 36" fill="none" stroke="#000" stroke-width="${Math.round(line * 100) / 100}" stroke-linecap="round" stroke-linejoin="round"><g transform="translate(0 ${SHIFT[kind]})">${DRAW[kind]}</g></svg>`)}`;
    drawn.set(key, uri);
  }
  return uri;
}

/** A machine, `height` points tall and 4:3; decoration beside its name, so it says nothing to a screen reader. */
export function MachineArt(props: { kind: MachineKind; height: number; tint: string }) {
  return <Image src={machineArt(props.kind, props.height)} accessibilityLabel="" style={{ flexShrink: 0, width: (props.height * 4) / 3, height: props.height, tintColor: props.tint }} />;
}

/** A machine by itself, at the head of its page. */
export function MachinePortrait(props: { kind: MachineKind; wide: boolean }) {
  return (
    <View style={{ flexShrink: 0, width: props.wide ? 148 : 96, height: props.wide ? 132 : 88, alignItems: "center", justifyContent: "center", borderRadius: corner.group, borderCurve: "continuous", backgroundColor: alpha(colors.text, 0.035) }}>
      <MachineArt kind={props.kind} height={props.wide ? 72 : 48} tint={colors.muted} />
    </View>
  );
}
