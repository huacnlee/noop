import type { CanvasRenderingContext2D } from "nsh";
import { Canvas, cleanup, createAnimatedValue, effect, lifecycle, Path2D, reduceMotion, signal, Text, untracked, View } from "nsh";
import { L } from "../state/i18n";
import { firstSeen, LINE_MS, waitingLine } from "../state/waiting";
import { alpha, colors } from "./theme";

const WIDTH = 34, HEIGHT = 18, STROKE = 2.25;

/** The app's mark as one closed line (a lemniscate), as points, so that its length is exact and a dash can run round it. */
const LOOP = (() => {
  const a = WIDTH / 2 - STROKE, points = Array.from({ length: 97 }, (_, i) => {
    const t = (i / 96) * 2 * Math.PI, k = 1 + Math.sin(t) ** 2;
    return [WIDTH / 2 + (a * Math.cos(t)) / k, HEIGHT / 2 + (1.25 * a * Math.sin(t) * Math.cos(t)) / k] as const;
  });
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return { length, d: `M${points.map(([x, y]) => `${x.toFixed(3)} ${y.toFixed(3)}`).join("L")}` };
})();
/** The light: the same head drawn with ever shorter, stronger strokes, which reads as a tail that fades. */
const LIGHT = [[0.46, 0.14], [0.36, 0.2], [0.26, 0.3], [0.16, 0.45], [0.07, 1]] as const;

/** A light running round the app's mark. The platform moves it, without JS; at rest the mark stands still. */
function LoopMark() {
  const moving = () => !reduceMotion() && lifecycle() !== "background";
  const clock = createAnimatedValue(0);
  effect(() => {
    if (moving()) clock.keyframes([0, 1], { duration: 2200, iterations: "infinite", easing: "linear" });
    else clock.set(0);
  });
  const line = (cx: CanvasRenderingContext2D) => { cx.lineWidth = STROKE; cx.lineCap = "round"; cx.lineJoin = "round"; return new Path2D(LOOP.d); };
  const track = (cx: CanvasRenderingContext2D) => { const path = line(cx); cx.strokeStyle = alpha(colors.text, moving() ? 0.13 : 0.4); cx.stroke(path); };
  const light = (cx: CanvasRenderingContext2D) => {
    const path = line(cx);
    cx.strokeStyle = colors.info;
    for (const [part, strength] of LIGHT) {
      const dash = part * LOOP.length;
      cx.setLineDash([dash, LOOP.length - dash]);
      cx.lineDashOffset = clock.interpolate({ inputRange: [0, 1], outputRange: [dash + LOOP.length, dash] });
      cx.globalAlpha = strength;
      cx.stroke(path);
    }
  };
  const layer = { position: "absolute", left: 0, top: 0, width: WIDTH, height: HEIGHT } as const;
  return (
    <View style={{ width: WIDTH, height: HEIGHT, flexShrink: 0 }}>
      <Canvas style={layer} draw={track} />
      <If when={moving()}><Canvas style={layer} draw={light} /></If>
    </View>
  );
}

/**
 * An answer is being prepared: the app's mark with a light running round it, and a line that changes every few seconds.
 * `since` is the hub's time of what is being answered: a row that is made again for it goes on where it was. Screen readers hear "Thinking" once.
 */
export function Waiting(props: { since: string; testID?: string }) {
  // the last wait named: the caller's is over a moment before this row goes, and the line must not change then
  const since = signal(untracked(() => props.since));
  const elapsed = () => Date.now() - firstSeen(untracked(since));
  const at = signal(elapsed());
  effect(() => {
    const next = props.since;
    if (!next || next === untracked(since)) return;
    since.set(next);
    at.set(elapsed());
  });
  const line = () => L(...waitingLine(since(), at()));
  // the old line leaves upwards, the next one comes from below
  const shown = createAnimatedValue(1), y = createAnimatedValue(0);
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(() => {
      if (untracked(reduceMotion)) { at.set(elapsed()); return next(); }
      shown.timing(0, { duration: 180, easing: "easeIn" });
      y.timing(-4, { duration: 180, easing: "easeIn" });
      timer = setTimeout(() => {
        at.set(elapsed());
        y.set(5);
        shown.timing(1, { duration: 300, easing: "easeOut" });
        y.timing(0, { duration: 300, easing: "easeOut" });
        next();
      }, 190);
    }, LINE_MS - (elapsed() % LINE_MS) + 1);
  };
  next();
  cleanup(() => clearTimeout(timer));
  return (
    <View testID={props.testID ?? "waiting"} role="status" accessibilityLabel={L("Thinking", "思考中")} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 24 }}>
      <LoopMark />
      <View accessibilityElementsHidden style={{ flexShrink: 1, minWidth: 0, opacity: shown, transform: [{ translateY: y }] }}>
        <Text testID="waiting-line" style={{ fontSize: 13.5, lineHeight: 20, color: colors.muted, numberOfLines: 1 }}>{line()}</Text>
      </View>
    </View>
  );
}
